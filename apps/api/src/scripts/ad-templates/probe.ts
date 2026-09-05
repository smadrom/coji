/** ffprobe → ProbedAssets artifact (work/probed.json). Probing happens ONCE,
 *  in the orchestrator; the render runner reads the artifact (no ffprobe in
 *  render-spike — its hardcoded compositor ffprobe is Windows-only).
 *  Pure parsing (parseFps/parseProbeJson/resolveSlotPath) is exported for tests. */
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type {
  ProbedAssets,
  ProbedVideo,
} from '../../../../../packages/render-spike/src/templates/timeline.ts';
import { loadManifest } from '../../../../../packages/render-spike/src/templates/types.ts';
import { resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';

export function parseFps(rate: string): number {
  const [num, den] = rate.split('/').map(Number);
  if (!num || !Number.isFinite(num)) return 0;
  return den ? num / den : num;
}

export function parseProbeJson(json: string): ProbedVideo {
  const j = JSON.parse(json) as {
    streams?: Array<{ width?: number; height?: number; r_frame_rate?: string }>;
    format?: { duration?: string };
  };
  const s = j.streams?.[0] ?? {};
  return {
    durationSec: Number(j.format?.duration ?? 0),
    width: s.width ?? 0,
    height: s.height ?? 0,
    fps: parseFps(s.r_frame_rate ?? '0/1'),
  };
}

export function probeVideo(path: string): ProbedVideo {
  const r = spawnSync(
    resolveFfprobePath(),
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,r_frame_rate:format=duration',
      '-of',
      'json',
      path,
    ],
    { encoding: 'utf8' },
  );
  if (r.status !== 0)
    throw new Error(`ffprobe failed for ${path}: ${(r.stderr ?? '').slice(0, 300)}`);
  return parseProbeJson(r.stdout);
}

/** Duration of an audio file (narration.wav) via format=duration. */
export function probeAudioSeconds(path: string): number {
  const r = spawnSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  );
  if (r.status !== 0)
    throw new Error(`ffprobe failed for ${path}: ${(r.stderr ?? '').slice(0, 300)}`);
  const s = Number(r.stdout.trim());
  if (!Number.isFinite(s) || s <= 0)
    throw new Error(`ffprobe returned invalid duration for ${path}: ${r.stdout}`);
  return s;
}

/** Relative slot paths resolve against the manifest file's directory. */
export function resolveSlotPath(manifestPath: string, p: string): string {
  return isAbsolute(p) ? p : resolve(dirname(manifestPath), p);
}

export async function probeStage(manifestPath: string): Promise<ProbedAssets> {
  const manifest = loadManifest(manifestPath);
  const repo = resolve(import.meta.dir, '../../../../..'); // ad-templates → root = 5 ups
  const workDir = join(repo, 'output', 'templates', manifest.videoId, 'work');
  const narrationPath = join(workDir, 'narration.wav');
  const probed: ProbedAssets = {
    genClip: probeVideo(resolveSlotPath(manifestPath, manifest.slots.genClip)),
    gameplay: probeVideo(resolveSlotPath(manifestPath, manifest.slots.gameplay)),
    endcard: probeVideo(resolveSlotPath(manifestPath, manifest.slots.endcard)),
    voSec: probeAudioSeconds(narrationPath),
  };
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, 'probed.json'), `${JSON.stringify(probed, null, 2)}\n`);
  return probed;
}
