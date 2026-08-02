/**
 * Ad-overlay render path — argv/filtergraph assertions with a fake ffmpeg
 * (same harness as ffmpeg-render.test.ts: a Bun script recording its argv).
 * Pure: no real ffmpeg, no DB, no network. Also guards the UGC regression:
 * a composition WITHOUT adOverlay must not gain any overlay filters.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RenderAdOverlay } from '@coji/shared/providers';
import { FfmpegRenderProvider, buildAdFilterGraph, quotedFilterPath } from './ffmpeg-render.ts';

let tmpDir: string;
let fakeFfmpegPath: string;
let argvFile: string;
let wrapperPath: string;
let server: ReturnType<typeof Bun.serve>;
let base: string;

const DUMMY_BYTES = new Uint8Array([0, 1, 2, 3, 4]);

function overlay(overrides: Partial<RenderAdOverlay> = {}): RenderAdOverlay {
  return {
    subtitles: [
      { from: 0, to: 2, text: 'Hello there my friend' },
      { from: 2, to: 4, text: 'Download this app now' },
    ],
    disclaimerText: 'Earnings are not guaranteed. Results may vary.',
    musicUrl: `${base}/music.mp3`,
    endCard: { iconUrl: `${base}/icon.png`, slogan: 'Play. Win. Cash out.', durationS: 4 },
    uiOverlays: [
      {
        from: 0,
        to: 2,
        templateUrl: `${base}/tpl.png`,
        amountText: '$42.00',
        region: { x: 140, y: 1420, fontSize: 84 },
      },
    ],
    expectedDurationSeconds: 8,
    ...overrides,
  };
}

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'coji-ffmpeg-ad-test-'));
  argvFile = join(tmpDir, 'argv.json');
  fakeFfmpegPath = join(tmpDir, 'fake-ffmpeg.ts');
  await writeFile(
    fakeFfmpegPath,
    `#!/usr/bin/env bun
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(args));
const yIdx = args.lastIndexOf('-y');
const out = yIdx !== -1 ? args[yIdx + 1] : null;
if (out) writeFileSync(out, '');
process.exit(0);
`,
  );
  if (process.platform !== 'win32') await chmod(fakeFfmpegPath, 0o755);
  wrapperPath = process.platform === 'win32' ? join(tmpDir, 'ffmpeg-fake.cmd') : fakeFfmpegPath;
  if (process.platform === 'win32') {
    await writeFile(wrapperPath, `@echo off\nbun "${fakeFfmpegPath}" %*\n`);
  }
  server = Bun.serve({
    port: 0,
    fetch() {
      return new Response(DUMMY_BYTES, { headers: { 'content-type': 'application/octet-stream' } });
    },
  });
  base = `http://localhost:${server.port}`;
});

afterAll(async () => {
  server.stop();
  await rm(tmpDir, { recursive: true, force: true });
});

async function readArgv(): Promise<string[]> {
  return JSON.parse(await Bun.file(argvFile).text()) as string[];
}

function makeProvider() {
  return new FfmpegRenderProvider({ ffmpegPath: wrapperPath, fps: 30, width: 640, height: 360 });
}

describe('quotedFilterPath', () => {
  test('windows drive + backslashes are escaped for the filtergraph', () => {
    expect(quotedFilterPath('C:\\tmp\\a b\\subs.ass')).toBe("'C\\:/tmp/a b/subs.ass'");
    expect(quotedFilterPath('/tmp/subs.ass')).toBe("'/tmp/subs.ass'");
  });
});

describe('buildAdFilterGraph (pure)', () => {
  const assets = {
    assPath: '/tmp/subs.ass',
    disclaimerPath: '/tmp/disc.txt',
    sloganPath: '/tmp/slogan.txt',
    amountPaths: ['/tmp/amount0.txt'],
    musicInputIndex: 2,
    iconInputIndex: 3,
    templateInputIndices: [4],
  };
  const o = overlay({ musicUrl: undefined, endCard: { slogan: 's', durationS: 4 } });

  test('music absent → anull instead of amix', () => {
    const fc = buildAdFilterGraph({
      clipCount: 2,
      trims: [undefined, undefined],
      fps: 30,
      width: 640,
      height: 360,
      overlay: o,
      assets: { ...assets, musicInputIndex: null },
    });
    expect(fc).not.toContain('amix');
    expect(fc).toContain('[an]anull[am]');
  });

  test('icon absent → null source on the end card', () => {
    const fc = buildAdFilterGraph({
      clipCount: 2,
      trims: [undefined, undefined],
      fps: 30,
      width: 640,
      height: 360,
      overlay: o,
      assets: { ...assets, iconInputIndex: null },
    });
    expect(fc).toContain('[ecbg]null[ec1]');
  });
});

describe('FfmpegRenderProvider ad overlays (argv assertions)', () => {
  test('full overlay: extra inputs, subtitles, ticker, amix music, end card, ui overlay', async () => {
    await writeFile(argvFile, '[]');
    const provider = makeProvider();
    const result = await provider.render({
      clips: [{ videoUrl: `${base}/a.mp4` }, { videoUrl: `${base}/b.mp4` }],
      fps: 30,
      width: 640,
      height: 360,
      adOverlay: overlay(),
    });
    // Untrimmed clips → end-card frames are NOT added; fallback is 8s * 30fps.
    expect(result.durationInFrames).toBe(240);
    const argv = await readArgv();
    const fc = argv[argv.indexOf('-filter_complex') + 1] ?? '';

    // 2 clips + music + icon + 1 template = 5 inputs.
    expect(argv.filter((a) => a === '-i')).toHaveLength(5);
    // Music loops; images loop for the expected total duration.
    expect(argv).toContain('-stream_loop');
    expect(argv).toContain('-loop');

    expect(fc).toContain("subtitles='");
    expect(fc).toContain('drawtext=textfile=');
    expect(fc).toContain('volume=0.15');
    expect(fc).toContain('amix=inputs=2:duration=first');
    expect(fc).toContain('afade=t=out:st=2.000:d=2'); // clipsS=8-4=4 → fade 2..4
    expect(fc).toContain('color=c=0x111111:s=640x360:d=4:r=30');
    expect(fc).toContain('anullsrc=r=48000:cl=stereo:d=4');
    expect(fc).toContain('concat=n=2:v=1:a=1[vcat][a]');
    expect(fc).toContain("overlay=0:0:enable='between(t,0.000,2.000)'");
    expect(fc).toContain('fontsize=84');
    expect(fc).toContain('x=w-mod(t*200\\,w+text_w)');
    // Per-clip trim/scale chains are the UGC ones.
    expect(fc).toContain('[0:v]null,');
    expect(fc).toContain('concat=n=2:v=1:a=1[vbase][abase]');
  });

  test('trims still apply in the ad path (seconds = frames / fps)', async () => {
    await writeFile(argvFile, '[]');
    const provider = makeProvider();
    const result = await provider.render({
      clips: [{ videoUrl: `${base}/a.mp4`, startFrom: 15, endAt: 60 }],
      fps: 30,
      width: 640,
      height: 360,
      adOverlay: overlay({
        uiOverlays: [],
        musicUrl: undefined,
        endCard: { slogan: 's', durationS: 4 },
      }),
    });
    // Trimmed 45 frames + 4s end card (120) = 165.
    expect(result.durationInFrames).toBe(165);
    const argv = await readArgv();
    const fc = argv[argv.indexOf('-filter_complex') + 1] ?? '';
    expect(fc).toContain('trim=start=0.500:end=2.000');
    expect(fc).toContain('atrim=start=0.500:end=2.000');
  });

  test('UGC regression: no adOverlay → zero overlay filters, 2 inputs', async () => {
    await writeFile(argvFile, '[]');
    const provider = makeProvider();
    await provider.render({
      clips: [{ videoUrl: `${base}/a.mp4` }, { videoUrl: `${base}/b.mp4` }],
      fps: 30,
    });
    const argv = await readArgv();
    const fc = argv[argv.indexOf('-filter_complex') + 1] ?? '';
    expect(argv.filter((a) => a === '-i')).toHaveLength(2);
    expect(fc).not.toContain('subtitles=');
    expect(fc).not.toContain('drawtext');
    expect(fc).not.toContain('amix');
    expect(fc).not.toContain('color=c=');
  });
});
