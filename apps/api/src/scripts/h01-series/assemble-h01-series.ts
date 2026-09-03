/**
 * Assemble the 5 final H01-series internal test renders:
 *   revoiced MiniMax hook (~5.2s) -> hard cut -> GPREF-001 gameplay segment,
 *   continuous Matilda narration (STS hook audio + brisk master body from
 *   3.247s), burned ASS subtitles (white bold, black outline, NO backing box;
 *   lime punch words; disclosure pinned top).
 *
 * Adapted from apps/api/src/scripts/assemble-h01v01-review.ts.
 * No paid calls. Local ffmpeg only.
 *
 *   bun apps/api/src/scripts/h01-series/assemble-h01-series.ts
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';
import { sha256 } from '../hook-conveyor/util.ts';

const ROOT = resolve(import.meta.dir, '../../../../..');
const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
// Caption fonts (Montserrat, OFL) shipped in-repo; copied into each workdir.
const FONTS_DIR = resolve(ROOT, 'apps/api/assets/fonts');
// Body audio starts at the "This is Freecash..." phrase inside the brisk
// master — the spoken "Ad: we may receive a referral reward." sentence
// (3.387-5.521s) is REMOVED entirely per Bogdan 2026-09-01 16:08.
const BODY_FROM_SECONDS = 5.524;
const MASTER_PATH = resolve(
  ROOT,
  'output/h01/runs/H01V01-audio-brisk-2026-08-27T1203-relayout/H01V01_narration.wav',
);
const ALIGNMENT_PATH = resolve(
  ROOT,
  'output/h01/runs/H01V01-audio-brisk-2026-08-27T1203-relayout/H01V01_alignment.json',
);
const SERIES_DIR = resolve(ROOT, 'output/hooks/h01-series');
const FINALS_DIR = resolve(ROOT, 'output/h01/finals/h01-series');
const GAMEPLAY_DIR =
  'G:/.shortcut-targets-by-id/1ObsEjvyxa_o6nMcSVgy_c3qXI2RGusDK/UGC_Tiktok/02_WORK/TIKTOK-001_US_AUDIENCE_VALIDATION/inputs/gameplay_references/GPREF-001_FREECASH_LEGACY_FINALS/originals';
const FINAL_DATE = '20260901';
const STS_COST_USD = 0.01;
const QC_SERIES_TOTAL_USD = 0.03;

export interface VariantJob {
  variant: string;
  take: number;
  opener: string;
  assetId: string;
  gameplayFile: string;
  gameplaySha256: string;
  /** Exact source time range in the original, "MM:SS.s-MM:SS.s". */
  range: string;
  rangeStartSec: number;
  rangeEndSec: number;
  /** Optional note recorded into the manifest (e.g. range extended beyond recommended). */
  rangeNote?: string;
  /** Locked variants (V01) keep the Bogdan-approved legacy mix exactly. */
  locked?: boolean;
  presetId?: string;
}

/** Per-run overrides (2026-09-03 voicetest flow): a variant can be assembled
 *  from a different narration master/alignment/hook-audio and written under a
 *  different videoId, without touching the locked series defaults. */
export interface AssembleOptions {
  videoId?: string;
  masterPath?: string;
  alignmentPath?: string;
  bodyFromSeconds?: number;
  /** Audio source for the narration hook segment (defaults to the take's
   *  final.mp4). The hook VIDEO always stays the take's final.mp4. */
  hookNarrationVideoPath?: string;
  /** Hook VIDEO override (2026-09-03 voicetest2: lipsynced take5). Also
   *  becomes the default narration hook source. */
  hookVideoPath?: string;
  /** Hook caption override: real word timings (e.g. forced alignment of a TTS
   *  hook) instead of the fixed H01V01-era karaoke times. */
  hookOverride?: { words: string[]; times: Array<[number, number]> };
  /** Static gain (dB) on the hook narration stem, applied BEFORE the concat
   *  and the bed mix (2026-09-03 voicetest3: STS hook of a calm H3Max source
   *  sits ~5-6 LU under the energetic TTS body — Bogdan: "use STS and just
   *  raise the volume"). Sidechain keys off the boosted narration, so ducking
   *  stays correct. */
  hookGainDb?: number;
  /** Optional filter chain prepended to the hook stem before hookGainDb
   *  (2026-09-03 v4: speech-density compression for sparse STS hooks — the
   *  integrated section loudness matched the body, but word-level dips made
   *  the hook read ~2x quieter perceptually). Example: 'speechnorm'. */
  hookChain?: string;
  /** Extra static duck (dB) on the bed during the hook section only
   *  (2026-09-03 v4): hook speech is sparse, so the bed masks it between
   *  words; the body relies on the sidechain instead. */
  hookBedExtraDuckDb?: number;
  /** Label recorded into manifest.hook.voice. */
  hookVoiceLabel?: string;
  /** Extra top-level fields merged into the manifest. */
  extraManifest?: Record<string, unknown>;
}

export const VARIANTS_PATH = resolve(import.meta.dir, 'variants.json');

export interface VariantsFile {
  meta: {
    bodyFromSeconds: number;
    playoutSeconds: number;
    endcardTailSeconds: number;
    presetDefault: string;
    /** Factory audio defaults (2026-09-03 v4, Bogdan) — see AudioConfig. */
    audio?: AudioConfig;
  };
  variants: Array<VariantJob & { presetId?: string; locked?: boolean }>;
}

export function loadVariantsFile(): VariantsFile {
  return JSON.parse(readFileSync(VARIANTS_PATH, 'utf8')) as VariantsFile;
}

/** Single source of truth: variants.json next to this script. produce-h01.ts
 *  auto-fills ranges via detect-endcard.ts; locked variants (V01) keep the
 *  Bogdan-approved manual range. */
export function loadJobs(): VariantJob[] {
  return loadVariantsFile().variants;
}



function probeDuration(path: string): number {
  const out = execFileSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  ).trim();
  const seconds = Number(out);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`ffprobe returned invalid duration for ${path}: ${out}`);
  }
  return seconds;
}

function assTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.round((clamped - Math.floor(clamped)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

interface AlignWord {
  text: string;
  start: number;
  end: number;
}

/** Words (text + start/end seconds) from the character-level ElevenLabs
 *  alignment of the brisk master narration. */
function wordsFromAlignment(a: {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}): AlignWord[] {
  const words: AlignWord[] = [];
  let cur: AlignWord | null = null;
  for (let i = 0; i < a.characters.length; i++) {
    const ch = a.characters[i]!;
    if (ch === ' ' || ch === '\n') {
      if (cur) {
        words.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur) cur = { text: '', start: a.character_start_times_seconds[i]!, end: a.character_end_times_seconds[i]! };
    cur.text += ch;
    cur.end = a.character_end_times_seconds[i]!;
  }
  if (cur) words.push(cur);
  return words;
}

/** Rough width estimate for Arial Black italic caps, in px. */
function estWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) {
    em += ch === ' ' ? 0.3 : /[MW]/.test(ch) ? 0.95 : /[IJ.,:'!?]/.test(ch) ? 0.38 : 0.66;
  }
  return em * size;
}

function buildAss(opts: {
  opener: string;
  speechOnsetSec: number;
  hookSeconds: number;
  shift: number;
  totalSeconds: number;
  bodyWords: AlignWord[];
  hookOverride?: { words: string[]; times: Array<[number, number]> };
}): string {
  const yellow = '{\\c&H0000E4FF&}';
  const white = '{\\c&H00FFFFFF&}';
  const { opener, speechOnsetSec, hookSeconds, shift, totalSeconds, bodyWords } = opts;
  // v12 (2026-09-01, Bogdan 16:08 verbatim): SHADOW instead of outline;
  // the "Ad: we may receive a referral reward." sentence is REMOVED completely
  // (audio: body starts at 5.524s of the master = "This is Freecash...";
  // captions: no AD: cues anywhere). Karaoke: the CURRENTLY SPOKEN word is
  // yellow, the rest of the page white; one ASS event per word, zero gaps.
  const BODY_SIZE = 100;
  type Part = { t: string; hot: boolean };
  const cues: Array<[number, number, string, string]> = [];
  const render = (parts: Part[]): string =>
    parts.map((p) => (p.hot ? `${yellow}${p.t}${white}` : p.t)).join(' ');

  // Hook karaoke — no word-level timings exist for the hook, so the words are
  // spread by the measured phrase boundaries (speech onset 1.708s, phrase end
  // ~4.94s; per Bogdan's brief: AH 1.71-2.3, GIRL 2.3-3.0, WHAT 3.9-4.2,
  // IS 4.2-4.5, THAT? 4.5-4.94). GIRL holds through the inter-phrase pause,
  // THAT? holds to the cut. The first event starts ~0.5s before speech.
  const hookStart = Math.max(0.8, speechOnsetSec - 0.5);
  // 2026-09-03 voicetest2: real hook word timings (forced alignment of the
  // TTS hook) override the fixed V01-era karaoke times.
  const hookWords = opts.hookOverride?.words ?? [...opener.split(' '), 'WHAT', 'IS', 'THAT?'];
  const hookTimes: Array<[number, number]> = opts.hookOverride?.times ?? [
    [hookStart, 2.3],
    [2.3, 3.9],
    [3.9, 4.2],
    [4.2, 4.5],
    [4.5, hookSeconds],
  ];
  const openerLen = opener.split(' ').length;
  hookWords.forEach((w, i) => {
    const windowWords = i < openerLen ? hookWords.slice(0, openerLen) : hookWords.slice(openerLen);
    cues.push([
      hookTimes[i]![0],
      hookTimes[i]![1],
      render(windowWords.map((t) => ({ t, hot: t === w }))),
      'HookBig',
    ]);
  });

  // v13 (2026-09-01, Bogdan): CapCut-style PAGED captions instead of the v12
  // micro-window karaoke (which degraded to ~1 word per frame and was hard to
  // read). Rules (constants below): phrases split on punctuation AND on
  // alignment gaps >= GAP_SPLIT_S; a page = PAGE_MIN..PAGE_MAX_WORDS words
  // (target ~PAGE_TARGET), <= PAGE_MAX_CHARS chars, wrapped to <=2 lines by
  // width; page span from real word timings (spans > PAGE_MAX_SPAN_S are
  // split); pages back-to-back, zero gaps; inside a page the CURRENTLY SPOKEN
  // word is yellow, the rest white (one ASS event per word). Short trailing
  // phrases (<3 words) merge forward when the merge stays within limits.
  const GAP_SPLIT_S = 0.3;
  const PAGE_MIN_WORDS = 3;
  const PAGE_TARGET = 6;
  const PAGE_MAX_WORDS = 7;
  const PAGE_MAX_CHARS = 32;
  const PAGE_MAX_SPAN_S = 3.0;
  const LINE_MAX_PX = 950;
  const wordCount = (ws: AlignWord[]): number => ws.length;
  const charCount = (ws: AlignWord[]): number => ws.map((w) => w.text.length).reduce((a, b) => a + b, 0) + ws.length - 1;
  const span = (ws: AlignWord[]): number => ws[ws.length - 1]!.end - ws[0]!.start;

  // 1. Phrase split: punctuation (. , ? !) ends a phrase; a >=0.3s alignment
  //    gap before the next word also ends it.
  const phrases: AlignWord[][] = [];
  let phrase: AlignWord[] = [];
  for (let i = 0; i < bodyWords.length; i++) {
    const w = bodyWords[i]!;
    phrase.push(w);
    const next = bodyWords[i + 1];
    const gap = next ? next.start - w.end : 0;
    if (/[.,?!]$/.test(w.text) || gap >= GAP_SPLIT_S) {
      phrases.push(phrase);
      phrase = [];
    }
  }
  if (phrase.length) phrases.push(phrase);

  // 2. Merge too-short phrases forward when the merged page stays in limits.
  const merged: AlignWord[][] = [];
  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i]!;
    const next = phrases[i + 1];
    if (
      p.length < PAGE_MIN_WORDS &&
      next &&
      wordCount([...p, ...next]) <= PAGE_TARGET &&
      charCount([...p, ...next]) <= PAGE_MAX_CHARS &&
      span([...p, ...next]) <= PAGE_MAX_SPAN_S
    ) {
      phrases[i + 1] = [...p, ...next];
    } else {
      merged.push(p);
    }
  }

  // 3. Split long phrases into pages (greedy <=PAGE_TARGET words and
  //    <=PAGE_MAX_CHARS), then rebalance a too-short trailing page.
  const pages: AlignWord[][] = [];
  for (const p of merged) {
    let rest = [...p];
    while (rest.length > 0) {
      const page: AlignWord[] = [];
      while (
        rest.length > 0 &&
        page.length < PAGE_TARGET &&
        charCount([...page, rest[0]!]) <= PAGE_MAX_CHARS
      ) {
        page.push(rest.shift()!);
      }
      if (page.length === 0) page.push(rest.shift()!); // a single overlong word still shows
      // Trailing remainder too short -> move words back from this page.
      while (rest.length > 0 && rest.length < PAGE_MIN_WORDS && page.length > PAGE_MIN_WORDS) {
        rest.unshift(page.pop()!);
      }
      pages.push(page);
    }
  }
  // 4. Pages spanning > PAGE_MAX_SPAN_S are halved by word count.
  const finalPages: AlignWord[][] = [];
  for (const p of pages) {
    if (span(p) > PAGE_MAX_SPAN_S && p.length > PAGE_MIN_WORDS) {
      const mid = Math.ceil(p.length / 2);
      finalPages.push(p.slice(0, mid), p.slice(mid));
    } else {
      finalPages.push(p);
    }
  }

  // 5. Wrap each page into <=2 lines by width (word indices per line).
  const wrapLines = (ws: AlignWord[]): number[][] => {
    const lines: number[][] = [[]];
    for (let idx = 0; idx < ws.length; idx++) {
      const cur = lines[lines.length - 1]!;
      const cand = [...cur.map((j) => ws[j]!.text.toUpperCase()), ws[idx]!.text.toUpperCase()];
      if (cur.length > 0 && estWidth(cand.join(' '), BODY_SIZE) > LINE_MAX_PX && lines.length < 2) {
        lines.push([idx]);
      } else {
        cur.push(idx);
      }
    }
    return lines;
  };

  // 6. Emit one ASS event per word; page text stays fixed inside the page,
  //    the spoken word is yellow. Events back-to-back, zero gaps; first body
  //    event clamps to the cut (hookSeconds).
  const flat: Array<{ w: AlignWord; page: AlignWord[]; lines: number[][] }> = [];
  for (const p of finalPages) {
    const lines = wrapLines(p);
    for (const w of p) flat.push({ w, page: p, lines });
  }
  for (let i = 0; i < flat.length; i++) {
    const { w, page, lines } = flat[i]!;
    const start = i === 0 ? hookSeconds : w.start + shift;
    const end = i + 1 < flat.length ? flat[i + 1]!.w.start + shift : w.end + shift + 0.2;
    // v14 (2026-09-01, Bogdan): display-only strip of dangling commas/periods
    // at PAGE and LINE ends ("WITH AVAILABLE GAMES," -> "WITH AVAILABLE GAMES").
    // Mid-phrase punctuation and "?" stay. Alignment/timing untouched.
    const text = lines
      .map((idxs) =>
        render(
          idxs.map((idx, j) => ({
            t:
              j === idxs.length - 1
                ? page[idx]!.text.toUpperCase().replace(/[,.]+$/, '')
                : page[idx]!.text.toUpperCase(),
            hot: page[idx] === w,
          })),
        ),
      )
      .join('\\N');
    cues.push([i === 0 ? hookSeconds : Math.max(hookSeconds, start), end, text, 'Body']);
  }
  // v15 (2026-09-01): the endcard cue "GET CASH NOW" is REMOVED — it was a
  // self-added embellishment, not in the locked script. Captions end with the
  // last narration page; the endcard plays unsigned.

  const header = `[Script Info]
PlayResX: ${WIDTH}
PlayResY: ${HEIGHT}
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Body,Arial Black,100,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,-1,0,0,100,100,0,0,1,0,10,2,40,40,320,1
Style: HookBig,Arial Black,120,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,-1,0,0,100,100,0,0,1,0,12,2,40,40,400,1
Style: Disclosure,Montserrat,23,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,1.5,0,8,60,60,12,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const disclosure = `Dialogue: 0,${assTime(0)},${assTime(totalSeconds)},Disclosure,,0,0,0,,AD • WE MAY RECEIVE A REFERRAL REWARD\\NAI-GENERATED HOST`;
  // v18 (2026-09-01): plain native ASS shadow — one layer, opaque black,
  // offset 5/6px. No dual-layer blur hacks.
  const lines = cues.map(
    ([from, to, text, style]) =>
      `Dialogue: 0,${assTime(from)},${assTime(to)},${style},,0,0,0,,${text}`,
  );
  return `${header}${disclosure}\n${lines.join('\n')}\n`;
}

/** Integrated loudness (LUFS) of an audio file/segment via ffmpeg ebur128. */
function measureIntegratedLufs(path: string, seg?: { ss?: number; to?: number; preFilter?: string }): number {
  return measureLoudness(path, seg).i;
}

/** Integrated LUFS + LRA + true peak via ebur128=peak=true (windowed QC,
 *  2026-09-03 v4). */
function measureLoudness(path: string, seg?: { ss?: number; to?: number; preFilter?: string }): { i: number; lra: number; truePeakDbfs: number } {
  const args: string[] = ['-nostats'];
  if (seg?.ss !== undefined) args.push('-ss', seg.ss.toFixed(3));
  if (seg?.to !== undefined) args.push('-to', seg.to.toFixed(3));
  args.push('-i', path, '-af', `${seg?.preFilter ? `${seg.preFilter},` : ''}ebur128=peak=true`, '-f', 'null', '-');
  const r = spawnSync(resolveFfmpegPath(), args, { encoding: 'utf8' });
  const stderr = r.stderr ?? '';
  if (r.status !== 0) throw new Error(`ffmpeg ebur128 failed for ${path}: ${stderr.slice(-300)}`);
  const i = [...stderr.matchAll(/Summary:[\s\S]*?I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)].pop()?.[1];
  const lra = [...stderr.matchAll(/LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/g)].pop()?.[1];
  const tp = [...stderr.matchAll(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)].pop()?.[1];
  if (i === undefined) throw new Error(`ebur128 parse failed for ${path}`);
  return {
    i: Number(i),
    lra: lra !== undefined ? Number(lra) : Number.NaN,
    truePeakDbfs: tp !== undefined ? Number(tp) : Number.NaN,
  };
}

/** 2026-09-03 (feedback doc item 1, PRIORITY): the bed used to be mixed at a
 *  FIXED 0.42 gain for every variant, but GPREF-001 sources differ in
 *  loudness (Scratch 030 is hot and drowned V03's voice, final measured
 *  -10.8 LUFS). Now: measure the bed source segment, gain it so the bed sits
 *  ~bedBelowNarrationLu under the narration, keep the sidechain ducking,
 *  then correct the final mix to ~masterTargetLufs integrated.
 *  2026-09-03 v4 (Bogdan): the hot master target matches the APPROVED V01
 *  reference (its body window reads ≈ −7…−9 LUFS, final ≈ −9…−11) — the v3
 *  −15 LUFS master sounded ~2x quieter than V01 and was rejected. All values
 *  live in variants.json meta.audio (pipeline default, per-variant capable).
 *  Locked variants (V01) keep the legacy fixed 0.42 path untouched. */
const BED_BELOW_NARRATION_LU = 9;
const TARGET_MIX_LUFS = -10;
const MIX_TOLERANCE_LU = 1.0;

interface AudioConfig {
  masterTargetLufs?: number;
  masterToleranceLu?: number;
  bedBelowNarrationLu?: number;
  /** Deeper bed duck during the hook section (hook speech is sparser and
   *  masks easier). Bed target during hook = narration − this many LU. */
  hookBedBelowNarrationLu?: number;
  hookDuckRampSeconds?: number;
  /** Speech-density chain for the hook stem (speechnorm/acompressor), applied
   *  before the hook gain auto-match. */
  hookChain?: string;
}

export async function assembleOne(job: VariantJob, masterSeconds: number, opts: AssembleOptions = {}): Promise<object> {
  if (job.take === 0) throw new Error(`${job.variant}: take not selected yet`);
  const videoId = opts.videoId ?? `${job.variant}-FINAL-${FINAL_DATE}`;
  const masterPath = opts.masterPath ?? MASTER_PATH;
  const alignmentPath = opts.alignmentPath ?? ALIGNMENT_PATH;
  const bodyFromSeconds = opts.bodyFromSeconds ?? BODY_FROM_SECONDS;
  const takeDir = join(SERIES_DIR, job.variant, `take${job.take}`);
  const hookPath = join(takeDir, 'final.mp4');
  const hookVideo = opts.hookVideoPath ?? hookPath;
  const hookNarrationSrc = opts.hookNarrationVideoPath ?? hookVideo;
  const hookSourcePath = join(takeDir, 'hook_h3max_source.mp4');
  const qcPath = join(takeDir, 'qc.json');
  const qc = JSON.parse(await readFile(qcPath, 'utf8')) as {
    ok: boolean;
    speechOnsetSec: number | null;
    transcript: string;
    expectedLine: string;
    costUsd: number;
  };
  if (qc.speechOnsetSec === null) throw new Error(`${job.variant}: qc speechOnsetSec is null`);

  const workDir = join(FINALS_DIR, 'work', videoId);
  await mkdir(workDir, { recursive: true });

  const hookSeconds = probeDuration(hookVideo);
  const gameplaySeconds = job.rangeEndSec - job.rangeStartSec;
  const shift = hookSeconds - bodyFromSeconds;
  const bodySeconds = masterSeconds - bodyFromSeconds;
  const totalSeconds = hookSeconds + gameplaySeconds;

  // 1. Continuous narration: hook audio (optionally gained, see
  // AssembleOptions.hookGainDb) + body from the narration master.
  const hookAudioPath = join(workDir, 'narration_hook.wav');
  execFileSync(resolveFfmpegPath(), [
    '-y', '-loglevel', 'error',
    '-i', hookNarrationSrc,
    '-vn',
    ...(opts.hookChain || opts.hookGainDb
      ? ['-af', `${opts.hookChain ? `${opts.hookChain},` : ''}${opts.hookGainDb ? `volume=${opts.hookGainDb.toFixed(1)}dB` : 'anull'}`]
      : []),
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
    hookAudioPath,
  ]);
  const narrationPath = join(workDir, 'narration_full.wav');
  execFileSync(resolveFfmpegPath(), [
    '-y', '-loglevel', 'error',
    '-i', hookAudioPath,
    '-i', masterPath,
    '-filter_complex',
    `[1:a]atrim=${bodyFromSeconds}:${masterSeconds},asetpts=PTS-STARTPTS[body];[0:a][body]concat=n=2:v=0:a=1[n];[n]atrim=0:${(hookSeconds + bodySeconds).toFixed(3)},asetpts=PTS-STARTPTS,apad[n2];[n2]atrim=0:${totalSeconds.toFixed(3)}[out]`,
    '-map', '[out]',
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
    narrationPath,
  ]);

  // 1b. Gameplay original audio as a background bed under the narration,
  // audible from 0:00 (Bogdan/Pavel 2026-09-01): the bed source range is the
  // video range shifted earlier by exactly hookSeconds — so the bed starts at
  // 0:00 (music plays under the hook) AND stays in sync with the gameplay
  // picture from the cut onward (same source, same offset). No adelay.
  // Static level ~0.42 (~-7.5 dB) pre-ducking; sidechaincompress keyed by the
  // full narration (hook + body) keeps the voice dominant; single 0.4s fade
  // at the very end only; alimiter against clipping.
  const gameplayPath = `${GAMEPLAY_DIR}/${job.gameplayFile}`;
  const bedStartSec = job.rangeStartSec - hookSeconds;
  // When the gameplay range starts closer to 0 than hookSeconds (H01V02..V05),
  // there is no source audio early enough to start the bed at 0:00 in sync.
  // Fix: take the source from 0 and DELAY it by (hookSeconds - rangeStartSec),
  // so the bed stays cut-synced (source rangeStartSec still lands exactly at the
  // cut) and the first seconds of the hook are simply silent in the bed.
  const bedDelaySec = Math.max(0, -bedStartSec);
  const bedFromSec = Math.max(0, bedStartSec);
  const bedEndSec = job.rangeEndSec;
  const bedDelayFilter =
    bedDelaySec > 0 ? `,adelay=${Math.round(bedDelaySec * 1000)}:all=1` : '';
  // v4: extra static bed duck during the hook section (timeline seconds —
  // runs after adelay, so `t` is the final timeline). volume:eval=frame with
  // a step at hookSeconds; short 0.15s ramps around the cut avoid clicks.
  const hookDuckDb = job.locked ? 0 : (opts.hookBedExtraDuckDb ?? 0);
  const bedHookDuckFilter =
    hookDuckDb > 0
      ? `,volume='if(lt(t,${(hookSeconds - 0.15).toFixed(3)}),${Math.pow(10, -hookDuckDb / 20).toFixed(4)},if(lt(t,${(hookSeconds + 0.15).toFixed(3)}),${Math.pow(10, -hookDuckDb / 40).toFixed(4)},1))':eval=frame`
      : '';
  const mixedAudioPath = join(workDir, 'audio_mixed.wav');
  const bedFadeOutStart = (totalSeconds - 0.4).toFixed(3);

  // Bed loudness normalization (2026-09-03, see constants above): locked
  // variants keep the legacy fixed 0.42 gain; the rest get a measured gain so
  // the bed sits ~9 LU under the narration BEFORE the sidechain.
  const narrationLufs = measureIntegratedLufs(narrationPath);
  const audioQc: Record<string, unknown> = {
    narrationIntegratedLufs: narrationLufs,
    bedTarget: `bed ≈ narration − ${BED_BELOW_NARRATION_LU} LU (pre-duck), mix ≈ ${TARGET_MIX_LUFS} LUFS integrated`,
  };
  if (opts.hookGainDb) audioQc.hookGainDb = opts.hookGainDb;
  let bedGainFilter: string;
  if (job.locked) {
    bedGainFilter = 'volume=0.42';
    audioQc.bedGain = 'legacy fixed volume=0.42 (locked variant)';
  } else {
    const bedLufs = measureIntegratedLufs(gameplayPath, {
      ss: bedFromSec,
      to: bedEndSec,
      preFilter: 'aresample=48000,pan=mono|c0=0.5*c0+0.5*c1',
    });
    const gainDb = Math.min(12, Math.max(-30, narrationLufs - BED_BELOW_NARRATION_LU - bedLufs));
    bedGainFilter = `volume=${gainDb.toFixed(1)}dB`;
    audioQc.bedSourceIntegratedLufs = bedLufs;
    audioQc.bedGainAppliedDb = Number(gainDb.toFixed(1));
    console.log(`[audio-qc] ${job.variant}: narration ${narrationLufs.toFixed(1)} LUFS, bed source ${bedLufs.toFixed(1)} LUFS → bed gain ${gainDb.toFixed(1)} dB`);
  }
  execFileSync(resolveFfmpegPath(), [
    '-y', '-loglevel', 'error',
    '-i', narrationPath,
    '-ss', bedFromSec.toFixed(3), '-to', bedEndSec.toFixed(3),
    '-i', gameplayPath,
    '-filter_complex',
    `[1:a]aresample=48000,pan=mono|c0=0.5*c0+0.5*c1,${bedGainFilter}${bedDelayFilter}${bedHookDuckFilter},afade=t=out:st=${bedFadeOutStart}:d=0.4[bed];` +
      `[bed][0:a]sidechaincompress=threshold=0.015:ratio=10:attack=15:release=500:makeup=1[ducked];` +
      // 2026-09-03 (v4): level=false — alimiter's default auto-level was a
      // hidden AGC pumping the bed ~+9 dB up whenever the narration paused
      // (founder's masking complaint: bed swells into inter-word gaps).
      // Locked variants keep the legacy chain.
      `[0:a][ducked]amix=inputs=2:duration=first:normalize=0,${job.locked ? 'alimiter=limit=0.95' : 'alimiter=limit=0.95:level=false'}[out]`,
    '-map', '[out]',
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
    mixedAudioPath,
  ]);

  // Post-mix QC gate: measure the mix, correct static gain toward
  // TARGET_MIX_LUFS when outside tolerance, re-measure. All numbers logged
  // into the manifest (no auto-block — test render, Bogdan eyeballs the QC).
  const mixLufsBefore = measureIntegratedLufs(mixedAudioPath);
  audioQc.mixIntegratedLufsBeforeCorrection = mixLufsBefore;
  if (!job.locked && Math.abs(mixLufsBefore - TARGET_MIX_LUFS) > MIX_TOLERANCE_LU) {
    const corrDb = Math.min(12, Math.max(-12, TARGET_MIX_LUFS - mixLufsBefore));
    const correctedPath = join(workDir, 'audio_mixed_corrected.wav');
    execFileSync(resolveFfmpegPath(), [
      '-y', '-loglevel', 'error',
      '-i', mixedAudioPath,
      '-af', `volume=${corrDb.toFixed(1)}dB,alimiter=limit=0.95`,
      '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
      correctedPath,
    ]);
    await copyFile(correctedPath, mixedAudioPath);
    audioQc.finalCorrectionDb = Number(corrDb.toFixed(1));
    console.log(`[audio-qc] ${job.variant}: mix ${mixLufsBefore.toFixed(1)} LUFS → corrected ${corrDb.toFixed(1)} dB`);
  }
  const mixLufsAfter = measureIntegratedLufs(mixedAudioPath);
  audioQc.mixIntegratedLufsFinal = mixLufsAfter;
  audioQc.balanceNarrationMinusBedLu =
    job.locked || audioQc.bedSourceIntegratedLufs === undefined
      ? undefined
      : Number((narrationLufs - (audioQc.bedSourceIntegratedLufs as number) - (audioQc.bedGainAppliedDb as number)).toFixed(1));
  console.log(`[audio-qc] ${job.variant}: final mix ${mixLufsAfter.toFixed(1)} LUFS (target ${TARGET_MIX_LUFS})`);

  // 2. Subtitles (ASS, no backing box; disclosure pinned on top).
  const assPath = join(workDir, 'burn.ass');
  await writeFile(assPath, buildAss({
    opener: job.opener,
    speechOnsetSec: qc.speechOnsetSec,
    hookSeconds,
    shift,
    totalSeconds,
    bodyWords: wordsFromAlignment(
      JSON.parse(await readFile(alignmentPath, 'utf8')),
    ).filter((w) => w.start >= bodyFromSeconds - 0.01),
    ...(opts.hookOverride ? { hookOverride: opts.hookOverride } : {}),
  }));

  // 3. Video: hook + gameplay segment scaled/padded into the letterbox canvas
  // (80px top bar), hard cut, burn.
  // Caption fonts (Montserrat, OFL) are copied next to burn.ass so the
  // subtitles filter can use a RELATIVE fontsdir — no Windows path escaping.
  const fontsDir = join(workDir, 'fonts');
  await mkdir(fontsDir, { recursive: true });
  for (const fontFile of ['Montserrat-ExtraBold.ttf', 'Montserrat-ExtraBoldItalic.ttf', 'Montserrat-Bold.ttf']) {
    await copyFile(join(FONTS_DIR, fontFile), join(fontsDir, fontFile));
  }
  // NO_SUBS=1 env lever: emit a clean cut (no burned captions) for external
  // captioning (CapCut), output gets a -NOSUBS suffix.
  const noSubs = process.env.NO_SUBS === '1';
  const finalPath = join(FINALS_DIR, `${videoId}${noSubs ? '-NOSUBS' : ''}.mp4`);
  const burnChain = noSubs
    ? '[vc]null[vout]'
    : '[vc]subtitles=burn.ass:fontsdir=fonts[vout]';
  execFileSync(
    resolveFfmpegPath(),
    [
      '-y', '-loglevel', 'error',
      '-i', hookVideo,
      '-ss', String(job.rangeStartSec), '-to', String(job.rangeEndSec),
      '-i', gameplayPath,
      '-i', mixedAudioPath,
      '-filter_complex',
      `[0:v]scale=${WIDTH}:1840:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:80:black,fps=${FPS},setsar=1,trim=0:${hookSeconds},setpts=PTS-STARTPTS[v0];[1:v]scale=${WIDTH}:1840:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:80:black,fps=${FPS},setsar=1,setpts=PTS-STARTPTS[v1];[v0][v1]concat=n=2:v=1:a=0[vc];${burnChain}`,
      '-map', '[vout]',
      '-map', '2:a',
      '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(FPS),
      '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart',
      finalPath,
    ],
    { cwd: workDir },
  );

  const finalBytes = new Uint8Array(await readFile(finalPath));
  const finalSeconds = probeDuration(finalPath);
  const manifest = {
    videoId,
    variant: job.variant,
    createdAt: new Date().toISOString(),
    kind: 'internal_test_render_no_publication',
    gameplay: {
      assetId: job.assetId,
      sourceFile: job.gameplayFile,
      sourcePath: gameplayPath,
      sourceTimeRange: job.range,
      sourceSha256: job.gameplaySha256,
      setId: 'GPREF-001_FREECASH_LEGACY_FINALS',
      ...(job.rangeNote ? { rangeNote: job.rangeNote } : {}),
    },
    hook: {
      variant: job.variant,
      take: job.take,
      sourcePath: hookSourcePath,
      sourceSha256: sha256(new Uint8Array(await readFile(hookSourcePath))),
      revoicedPath: hookVideo,
      revoicedSha256: sha256(new Uint8Array(await readFile(hookVideo))),
      voice: opts.hookVoiceLabel ?? 'ElevenLabs STS Matilda (XrExE9yKIg1WjnnlVkGX)',
      seconds: hookSeconds,
    },
    qc: {
      ok: qc.ok,
      transcript: qc.transcript,
      expectedLine: qc.expectedLine,
      speechOnsetSec: qc.speechOnsetSec,
      promptVersion: 'h3-t4-no-pause',
    },
    narration: {
      masterPath,
      bodyFromSeconds,
      masterSeconds,
      note: 'STS hook audio + brisk master body, apad/atrim to totalSeconds',
      audioNote:
        'v12 (2026-09-01, per Bogdan 16:08): "Ad: we may receive a referral reward." REMOVED ' +
        'from the audio — body now starts at 5.524s of the master ("This is Freecash..."), ' +
        'shift = hookSeconds - 5.524 = -0.369s. Gameplay original audio (music+SFX) as ' +
        'background bed audible from 0:00 — bed source range = video range shifted earlier by ' +
        'hookSeconds (12.109-30.04s for H01V01), laid from 0:00 with NO adelay, cut-synced with ' +
        'the gameplay picture from 5.155s onward. Static volume 0.42 (~-7.5 dB) pre-ducking, ' +
        'sidechaincompress (threshold 0.015, ratio 10, attack 15ms, release 500ms) keyed by the ' +
        'full narration, 0.4s fade-out only at the very end, amix normalize=0, alimiter 0.95. ' +
        'Supersedes v7 (bed 9.845-30.04, body from 3.247s).',
    },
    timeline: {
      hookSeconds,
      cutAtSeconds: hookSeconds,
      gameplaySeconds,
      totalSeconds,
    },
    subtitles: {
      assPath,
      style: 'white bold, black outline, no backing box; lime punch words; disclosure pinned top',
      subtitlesNote:
        'v3 (2026-09-01, per user decision): letterbox top bar 80px with disclosure — every ' +
        'segment scaled to fit 1080x1840 (force_original_aspect_ratio=decrease, nothing ' +
        'cropped) and padded onto a 1080x1920 black canvas at y=80; the disclosure sits in ' +
        'the permanent black bar (Arial 24, top-center, no backing box needed), so its ' +
        'position never collides with baked-in gameplay UI. Supersedes the v2 probe ' +
        '(BorderStyle=3 box over video). Duplicate body cue "Ad: we may receive a referral ' +
        'reward." still removed (covered by the pinned disclosure); Body MarginV 230. ' +
        'v4 (2026-09-01): hook captions (HookBig) moved from top-center to bottom-center ' +
        'MarginV 330 (lower third, above Body cues and baked gameplay disclaimers; hook and ' +
        'body cues never overlap in time). ' +
        'v7 (2026-09-01): Montserrat ExtraBold captions probe — Body 46->44 and HookBig 68 in ' +
        'Montserrat ExtraBold, Disclosure in Montserrat Bold 23 (fonts from the OFL-licensed ' +
        'JulietaUla/Montserrat repo, shipped in apps/api/assets/fonts, loaded via a relative ' +
        'fontsdir copied into the workdir; NOT installed system-wide). ' +
        'v8 (2026-09-01): Bogdan reference style — Montserrat ExtraBold Italic, ALL CAPS, ' +
        'yellow accents ({\\c&H0000E4FF&} ~#FFE400) replacing lime; Body 44->42 for caps+italic ' +
        'width, HookBig stays 68; Disclosure unchanged (Montserrat Bold 23). ' +
        'v9 (2026-09-01): Bogdan big-caption reference — HookBig 68->172 (line ~86% of frame ' +
        'width, MarginV 330->400, outline 5), hook opener text "AH GIRL" all-white (no yellow); ' +
        'Body 42->56 re-chunked to 2-3 short lines via \\N, MarginV 230->400; captions now run ' +
        'to the very end: final cue "GET CASH NOW" (yellow CASH) 19.0s->end over the endcard ' +
        '(endcard appears ~17.2s but the FOLLOW cue holds until 18.97s, so the final cue starts ' +
        'at 19.0s to avoid overlap). ' +
        'v10 (2026-09-01): continuous karaoke captions from alignment, uniform large size, no ' +
        'gaps, per Bogdan — body cues built from H01V01_alignment.json word timings (1-3 words ' +
        'per cue by ~980px width budget, back-to-back), Body 56->140 to match HookBig 172, ' +
        'first body cue starts exactly at the cut, hook opener starts ~0.5s before speech, ' +
        'final GET CASH NOW from the last narration word to the very end. The spoken "Ad: we ' +
        'may receive a referral reward." sentence is back as karaoke cues (it is the actual ' +
        'narration; the disclosure bar still covers the claim statically). ' +
        'v11 (2026-09-01): font matched to Bogdan reference — Arial Black (system ' +
        'ariblk.ttf, NOT copied into the repo — proprietary Microsoft font) with libass ' +
        'synthetic italic; Montserrat ExtraBold Italic rejected by the customer. ' +
        'v12 (2026-09-01, Bogdan 16:08 verbatim): SHADOW instead of outline (Outline=0, ' +
        'Shadow=4, BackColour=&H90000000) on HookBig/Body; karaoke now highlights the ' +
        'CURRENTLY SPOKEN word in yellow inside a sliding 3-4 word window (one ASS event ' +
        'per word, back-to-back, zero gaps); "Ad: we may receive a referral reward." removed ' +
        'COMPLETELY — from captions AND from audio (body starts at 5.524s of the master). ' +
        'Sizes recalibrated for Arial Black: HookBig 172->120, Body 140->100 (Montserrat-era ' +
        'sizes clipped at frame edges). Timeline and bed approach unchanged. ' +
        'v13 (2026-09-01): CapCut-style phrase pages 3-7 words, word highlight, per Bogdan — ' +
        'pages built from alignment (split on punctuation and >=0.3s gaps, merged/split to ' +
        '3-7 words and <=32 chars, <=2 lines by width, back-to-back no gaps), replacing the ' +
        'v12 micro-window karaoke that degraded to ~1 word per frame. ' +
        'v14 (2026-09-01): display-only strip of dangling commas/periods at page and line ' +
        'ends (Bogdan: trailing punctuation looks dumb); mid-phrase punctuation and "?" kept. ' +
        'v15 (2026-09-01): endcard cue GET CASH NOW removed (was self-added, not in locked ' +
        'script) — captions end with the last narration page, the endcard plays unsigned. ' +
        'v16 (2026-09-01): shadow strengthened (Bogdan: text blended into busy backgrounds) — ' +
        'HookBig/Body Outline=0, Shadow 4->7, BackColour &H90000000->&H40000000, single layer ' +
        '(no dual layer needed at this strength, no outline, no ghosting). ' +
        'v17 (2026-09-01): two-layer CapCut-style shadow per Bogdan close-up reference — ' +
        'libass cannot do sharp text + blurred dense shadow in one style, so every caption is ' +
        'emitted twice: Layer 0 same text fully black with inline {lur4scx103scy103} ' +
        '(MarginV -8px so the blob hugs glyphs slightly low), Layer 1 sharp white/yellow text, ' +
        'Outline=0, Shadow=0. SUPERSEDED by v18 (2026-09-01): dual-layer hack removed — plain native ASS shadow, one layer, Outline=0, Shadow 5 (Body) / 6 (HookBig), BackColour=&H00000000 opaque black.',
    },
    spend: {
      qcThisTakeUsd: qc.costUsd,
      stsThisTakeUsd: STS_COST_USD,
      qcSeriesTotalUsd: QC_SERIES_TOTAL_USD,
      note: 'no other paid calls; local ffmpeg only',
    },
    outputs: {
      finalPath,
      finalSha256: sha256(finalBytes),
      finalSeconds,
      narrationPath,
    },
    audioQc,
    ...(opts.extraManifest ?? {}),
  };
  const manifestPath = join(FINALS_DIR, `${videoId}_manifest.json`);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ videoId, finalPath, finalSeconds, manifestPath }));
  return manifest;
}

async function main(): Promise<void> {
  await mkdir(FINALS_DIR, { recursive: true });
  const masterSeconds = probeDuration(MASTER_PATH);
  const only = process.argv[2];
  if (!only) {
    throw new Error(
      'variant argument is required (e.g. `bun assemble-h01-series.ts H01V01`) — ' +
        'refusing to rebuild everything implicitly so finished finals are never clobbered',
    );
  }
  for (const job of loadJobs()) {
    if (job.variant !== only) continue;
    console.log(`assembling ${job.variant} ...`);
    await assembleOne(job, masterSeconds);
  }
  console.log('done.');
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
