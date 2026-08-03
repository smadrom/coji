/**
 * FfmpegRenderProvider — the real RenderProvider for coji's export.
 *
 * The clips are ALREADY rendered videos (HeyGen talking-head mp4s). So "export"
 * is a trim + concatenate, not a frame-by-frame composite — ffmpeg is the right
 * tool (orders of magnitude lighter/faster than spinning up Remotion+Chromium to
 * re-render existing video).
 *
 * For each clip we:
 *   1. download the bytes (the caller passes signed http(s) URLs, ADR-5),
 *   2. trim to its in/out points (startFrom/endAt, in frames → seconds),
 *   3. normalise to a common size/fps/pixel-format/sample-rate,
 * then concat all clips (video + audio) into one mp4 with `+faststart`.
 *
 * GCO ad-mode: when the composition carries `adOverlay`, the graph additionally
 * burns ASS subtitles (Roboto via fontconfig), a scrolling disclaimer ticker,
 * background music (volume 0.15 + amix + fade-out before the end card), a
 * generated end card (flat bg + icon + slogan), and per-beat UI-template
 * overlays with the auto-filled amount. Dynamic TEXT is passed via textfile=
 * (drawtext's multi-level text escaping is a known footgun); only paths are
 * escaped (quotedFilterPath). A composition WITHOUT adOverlay produces the SAME
 * filtergraph/argv as before — guarded by the unmodified ffmpeg-render.test.ts.
 *
 * ffmpeg is invoked via argv (no shell) so the filtergraph needs no shell
 * escaping.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  RenderAdOverlay,
  RenderComposition,
  RenderProvider,
  RenderResult,
} from '@coji/shared/providers';
import { buildAssDocument, chunkSubtitles } from '@coji/shared/subtitles';

const DEFAULT_FPS = 30;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;
const DEFAULT_FONT = 'Roboto';
/** Background music under the VO (design spec: volume 0.15). */
const MUSIC_VOLUME = 0.15;
const MUSIC_FADE_OUT_S = 2;
/** Disclaimer ticker: px/second, 140px above the bottom edge. */
const TICKER_SPEED_PX_S = 200;
const TICKER_Y_FROM_BOTTOM = 140;
const END_CARD_BG = '0x111111';

export interface FfmpegRenderProviderOptions {
  /** ffmpeg binary (default: `ffmpeg` on PATH). */
  ffmpegPath?: string;
  fps?: number;
  width?: number;
  height?: number;
  /** Font family for drawtext/ASS (fontconfig-resolved; substitutes when absent). */
  fontName?: string;
  /**
   * Base URL used to resolve RELATIVE asset URLs before fetching (local-fs
   * signed URLs are same-origin paths like `/files?key&exp&sig`; fetch needs
   * absolute). Default: loopback origin on $PORT (the API serves /files).
   */
  internalBaseUrl?: string;
}

/** Loopback default — the API serves the local-fs /files route itself. */
const DEFAULT_INTERNAL_BASE_URL = `http://127.0.0.1:${process.env.PORT || 3001}`;

/**
 * Resolve an asset URL to an absolute http(s) URL for server-side fetch.
 * Absolute URLs pass through; same-origin relative paths (`/files?…`, minted
 * by the local-fs storage signing) resolve against `internalBaseUrl`; anything
 * else is a bug in the caller and fails loudly.
 */
export function resolveFetchUrl(url: string, internalBaseUrl: string): string {
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  if (url.startsWith('/')) return new URL(url, internalBaseUrl).toString();
  throw new Error(
    `render: cannot fetch asset URL '${url}' — expected absolute http(s) or '/'-relative`,
  );
}

/** Run a command to completion; reject with stderr tail on a non-zero exit. */
function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (d) => {
      stderr += String(d);
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on('error', (err) => reject(new Error(`${cmd} spawn failed: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-1200)}`));
    });
  });
}

/** Build an ffmpeg trim expression (seconds), or null/anull when no trim. */
function trimExpr(kind: 'v' | 'a', start: number | undefined, end: number | undefined): string {
  const fn = kind === 'v' ? 'trim' : 'atrim';
  if (start == null && end == null) return kind === 'v' ? 'null' : 'anull';
  const parts: string[] = [];
  if (start != null) parts.push(`start=${start.toFixed(3)}`);
  if (end != null) parts.push(`end=${end.toFixed(3)}`);
  return `${fn}=${parts.join(':')}`;
}

/**
 * Quote a filesystem path for use inside -filter_complex. argv is passed
 * without a shell, but the filtergraph PARSER still splits on ':' — Windows
 * drive letters must be escaped and the value single-quoted.
 */
export function quotedFilterPath(p: string): string {
  return `'${p.replace(/\\/g, '/').replace(/:/g, '\\:')}'`;
}

/** Per-clip trim+normalise chains — SHARED by the UGC and ad graphs (identical strings). */
function clipChains(
  i: number,
  trim: { start?: number; end?: number } | undefined,
  fps: number,
  w: number,
  h: number,
): { video: string; audio: string } {
  const start = trim?.start;
  const end = trim?.end;
  return {
    video:
      `[${i}:v]${trimExpr('v', start, end)},setpts=PTS-STARTPTS,` +
      // COVER (fill + center-crop) — not letterbox (no black bars on 9:16).
      `scale=${w}:${h}:force_original_aspect_ratio=increase,` +
      `crop=${w}:${h},fps=${fps},format=yuv420p[v${i}]`,
    audio: `[${i}:a]${trimExpr('a', start, end)},asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0[a${i}]`,
  };
}

export interface AdGraphAssets {
  /** .ass file path (subtitles filter). */
  assPath: string;
  /** Plain-text files for drawtext (textfile= avoids ALL text escaping). */
  disclaimerPath: string;
  sloganPath: string;
  /** One amount text file per uiOverlay (same order). */
  amountPaths: string[];
  /** ffmpeg input index of the music track; null → no music. */
  musicInputIndex: number | null;
  /** ffmpeg input index of the end-card icon; null → text-only card. */
  iconInputIndex: number | null;
  /** ffmpeg input index per uiOverlay template PNG (same order). */
  templateInputIndices: number[];
}

/**
 * The ad-mode -filter_complex (pure string builder — unit-tested without
 * ffmpeg). Layout:
 *   clips → trim/scale → concat → [UI overlays] → subtitles → [vmain]
 *   end card (color bg + icon + slogan) → [ecv] (+ silent audio)
 *   [vmain][am][ecv][eca] → concat n=2 → ticker over the WHOLE video → [v][a]
 */
export function buildAdFilterGraph(args: {
  clipCount: number;
  trims: ({ start?: number; end?: number } | undefined)[];
  fps: number;
  width: number;
  height: number;
  overlay: RenderAdOverlay;
  assets: AdGraphAssets;
  fontName?: string;
}): string {
  const { clipCount, trims, fps, width: w, height: h, overlay, assets } = args;
  const font = args.fontName ?? DEFAULT_FONT;
  const parts: string[] = [];
  const concatInputs: string[] = [];

  for (let i = 0; i < clipCount; i++) {
    const c = clipChains(i, trims[i], fps, w, h);
    parts.push(c.video, c.audio);
    concatInputs.push(`[v${i}][a${i}]`);
  }
  parts.push(`${concatInputs.join('')}concat=n=${clipCount}:v=1:a=1[vbase][abase]`);
  parts.push('[abase]aresample=48000,aformat=channel_layouts=stereo[an]');

  // UI-template overlays (fullscreen PNG + the auto-filled amount).
  // shortest=1 on every overlay: the looped image inputs (-loop 1 -t totalS)
  // are LONGER than the main stream, and framesync would otherwise stretch the
  // output to the secondary's length (real-ffmpeg smoke test caught +100%).
  let cur = 'vbase';
  overlay.uiOverlays.forEach((o, j) => {
    const tIn = assets.templateInputIndices[j];
    const enable = `enable='between(t,${o.from.toFixed(3)},${o.to.toFixed(3)})'`;
    parts.push(`[${cur}][${tIn}:v]overlay=0:0:${enable}:shortest=1[u${j}img]`);
    parts.push(
      `[u${j}img]drawtext=textfile=${quotedFilterPath(assets.amountPaths[j]!)}:` +
        `font='${font}':fontcolor=white:fontsize=${o.region.fontSize}:` +
        `x=${o.region.x}:y=${o.region.y}:borderw=2:bordercolor=black:${enable}[u${j}txt]`,
    );
    cur = `u${j}txt`;
  });

  // Burned ASS subtitles (Roboto via fontconfig; chunked upstream).
  parts.push(`[${cur}]subtitles=${quotedFilterPath(assets.assPath)}[vmain]`);

  // End card: flat bg + centred icon + slogan (no CTA button by design).
  const ec = overlay.endCard.durationS;
  parts.push(`color=c=${END_CARD_BG}:s=${w}x${h}:d=${ec}:r=${fps},format=yuv420p[ecbg]`);
  if (assets.iconInputIndex != null) {
    parts.push(`[ecbg][${assets.iconInputIndex}:v]overlay=(W-w)/2:(H-h)/2-240:shortest=1[ec1]`);
  } else {
    parts.push('[ecbg]null[ec1]');
  }
  parts.push(
    `[ec1]drawtext=textfile=${quotedFilterPath(assets.sloganPath)}:font='${font}':fontcolor=white:fontsize=72:borderw=2:bordercolor=black:x=(w-text_w)/2:y=h/2+160[ecv]`,
  );
  parts.push(`anullsrc=r=48000:cl=stereo:d=${ec}[eca]`);

  // Background music under the CLIPS, faded out before the end card.
  const clipsS = Math.max(0, overlay.expectedDurationSeconds - ec);
  if (assets.musicInputIndex != null) {
    const fadeStart = Math.max(0, clipsS - MUSIC_FADE_OUT_S);
    parts.push(
      `[${assets.musicInputIndex}:a]atrim=0:${clipsS.toFixed(3)},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=channel_layouts=stereo,volume=${MUSIC_VOLUME},` +
        `afade=t=out:st=${fadeStart.toFixed(3)}:d=${MUSIC_FADE_OUT_S}[mus]`,
    );
    parts.push('[an][mus]amix=inputs=2:duration=first:dropout_transition=0[am]');
  } else {
    parts.push('[an]anull[am]');
  }

  // Stitch clips + end card, then the disclaimer ticker over the WHOLE video.
  parts.push('[vmain][am][ecv][eca]concat=n=2:v=1:a=1[vcat][a]');
  parts.push(
    `[vcat]drawtext=textfile=${quotedFilterPath(assets.disclaimerPath)}:` +
      `font='${font}':fontcolor=white:fontsize=40:borderw=2:bordercolor=black:` +
      `x=w-mod(t*${TICKER_SPEED_PX_S}\\,w+text_w):y=h-${TICKER_Y_FROM_BOTTOM}[v]`,
  );
  return parts.join(';');
}

/** Download `url` to `path` (server-side). Relative URLs (local-fs `/files?…`)
 *  are resolved against `internalBaseUrl` first — fetch needs absolute (ADR-5). */
async function download(
  url: string,
  path: string,
  what: string,
  internalBaseUrl: string,
): Promise<void> {
  const res = await fetch(resolveFetchUrl(url, internalBaseUrl));
  if (!res.ok) throw new Error(`render: ${what} download failed (${res.status})`);
  await writeFile(path, Buffer.from(await res.arrayBuffer()));
}

export class FfmpegRenderProvider implements RenderProvider {
  readonly #ffmpeg: string;
  readonly #fps: number;
  readonly #width: number;
  readonly #height: number;
  readonly #fontName: string;
  readonly #internalBaseUrl: string;

  constructor(opts: FfmpegRenderProviderOptions = {}) {
    this.#ffmpeg = opts.ffmpegPath ?? 'ffmpeg';
    this.#fps = opts.fps ?? DEFAULT_FPS;
    this.#width = opts.width ?? DEFAULT_WIDTH;
    this.#height = opts.height ?? DEFAULT_HEIGHT;
    this.#fontName = opts.fontName ?? DEFAULT_FONT;
    this.#internalBaseUrl = opts.internalBaseUrl ?? DEFAULT_INTERNAL_BASE_URL;
  }

  async render(composition: RenderComposition): Promise<RenderResult> {
    const clips = composition.clips ?? [];
    if (clips.length === 0) throw new Error('render: composition has no clips');

    const fps = composition.fps ?? this.#fps;
    const w = composition.width ?? this.#width;
    const h = composition.height ?? this.#height;
    const overlay = composition.adOverlay;

    const dir = await mkdtemp(join(tmpdir(), 'coji-ffmpeg-'));
    try {
      // 1) Download each clip to a temp file.
      const clipPaths: string[] = [];
      for (let i = 0; i < clips.length; i++) {
        const url = clips[i]?.videoUrl;
        if (!url) throw new Error(`render: clip ${i} has no videoUrl`);
        const p = join(dir, `in${i}.mp4`);
        await download(url, p, `clip ${i}`, this.#internalBaseUrl);
        clipPaths.push(p);
      }

      const trims = clips.map((c) => ({
        start: c.startFrom != null ? c.startFrom / fps : undefined,
        end: c.endAt != null ? c.endAt / fps : undefined,
      }));
      let totalFrames = 0;
      for (const c of clips) {
        if (c.startFrom != null && c.endAt != null)
          totalFrames += Math.max(1, c.endAt - c.startFrom);
      }

      const inputArgs: string[] = clipPaths.flatMap((p) => ['-i', p]);
      let filter: string;

      if (!overlay) {
        // 2a) UGC path: UNCHANGED trim+normalise+concat (no overlays).
        const filterParts: string[] = [];
        const concatInputs: string[] = [];
        clips.forEach((_, i) => {
          const c = clipChains(i, trims[i], fps, w, h);
          filterParts.push(c.video, c.audio);
          concatInputs.push(`[v${i}][a${i}]`);
        });
        filter = `${filterParts.join(';')};${concatInputs.join('')}concat=n=${clips.length}:v=1:a=1[v][a]`;
      } else {
        // 2b) Ad path: download + prepare overlay assets, build the ad graph.
        const musicPath = overlay.musicUrl ? join(dir, 'music.mp3') : null;
        if (overlay.musicUrl)
          await download(overlay.musicUrl, musicPath as string, 'music', this.#internalBaseUrl);
        const iconPath = overlay.endCard.iconUrl ? join(dir, 'icon.png') : null;
        if (overlay.endCard.iconUrl)
          await download(
            overlay.endCard.iconUrl,
            iconPath as string,
            'end-card icon',
            this.#internalBaseUrl,
          );
        const templatePaths: string[] = [];
        for (let j = 0; j < overlay.uiOverlays.length; j++) {
          const p = join(dir, `tpl${j}.png`);
          await download(
            overlay.uiOverlays[j]!.templateUrl,
            p,
            `ui template ${j}`,
            this.#internalBaseUrl,
          );
          templatePaths.push(p);
        }

        // Text assets (textfile= sidesteps drawtext's multi-level escaping).
        const assPath = join(dir, 'subs.ass');
        await writeFile(
          assPath,
          buildAssDocument(chunkSubtitles(overlay.subtitles), {
            playResX: w,
            playResY: h,
            fontName: this.#fontName,
          }),
        );
        const disclaimerPath = join(dir, 'disclaimer.txt');
        await writeFile(disclaimerPath, overlay.disclaimerText);
        const sloganPath = join(dir, 'slogan.txt');
        await writeFile(sloganPath, overlay.endCard.slogan);
        const amountPaths: string[] = [];
        for (let j = 0; j < overlay.uiOverlays.length; j++) {
          const p = join(dir, `amount${j}.txt`);
          await writeFile(p, overlay.uiOverlays[j]!.amountText);
          amountPaths.push(p);
        }

        // Extra inputs AFTER the clips (per-input option flags bind to the
        // next -i): music loops (covers any VO length); images loop for the
        // expected total duration so `enable=between(t,…)` windows work.
        const totalS = overlay.expectedDurationSeconds;
        let nextIndex = clipPaths.length;
        let musicInputIndex: number | null = null;
        if (musicPath) {
          musicInputIndex = nextIndex++;
          inputArgs.push('-stream_loop', '-1', '-i', musicPath);
        }
        let iconInputIndex: number | null = null;
        if (iconPath) {
          iconInputIndex = nextIndex++;
          inputArgs.push('-loop', '1', '-t', String(totalS), '-i', iconPath);
        }
        const templateInputIndices: number[] = [];
        for (const p of templatePaths) {
          templateInputIndices.push(nextIndex++);
          inputArgs.push('-loop', '1', '-t', String(totalS), '-i', p);
        }

        filter = buildAdFilterGraph({
          clipCount: clips.length,
          trims,
          fps,
          width: w,
          height: h,
          overlay,
          assets: {
            assPath,
            disclaimerPath,
            sloganPath,
            amountPaths,
            musicInputIndex,
            iconInputIndex,
            templateInputIndices,
          },
          fontName: this.#fontName,
        });
        // End-card frames only count on top of REAL trimmed frames — with
        // untrimmed clips totalFrames stays 0 so the fallback below yields
        // expectedDurationSeconds * fps (clips + end card), not end-card-only.
        if (totalFrames > 0) totalFrames += Math.round(overlay.endCard.durationS * fps);
      }

      // 3) Render.
      const out = join(dir, 'out.mp4');
      const args = [
        ...inputArgs,
        '-filter_complex',
        filter,
        '-map',
        '[v]',
        '-map',
        '[a]',
        '-r',
        String(fps),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        '-y',
        out,
      ];
      await run(this.#ffmpeg, args);

      const bytes = await readFile(out);
      return {
        bytes: new Uint8Array(bytes),
        contentType: 'video/mp4',
        durationInFrames:
          totalFrames > 0 ? totalFrames : Math.round((overlay?.expectedDurationSeconds ?? 1) * fps),
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
