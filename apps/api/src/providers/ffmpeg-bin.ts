/**
 * ffmpeg/ffprobe binary resolution for the render provider + tech QC.
 *
 * Chain: FFMPEG_PATH/FFPROBE_PATH env lever → PATH (Bun.which — the Docker
 * image installs ffmpeg via apk, so that path keeps working unchanged) → the
 * project-local ffmpeg-static/ffprobe-static binaries → the bare name (the
 * spawn error then surfaces as before). The packaged require() is wrapped in
 * try/catch so this module works before the packages are installed.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function packaged(bin: 'ffmpeg' | 'ffprobe'): string | null {
  try {
    if (bin === 'ffmpeg') {
      const p = require('ffmpeg-static') as string | null;
      return p && existsSync(p) ? p : null;
    }
    const m = require('ffprobe-static') as { path?: string };
    return m.path && existsSync(m.path) ? m.path : null;
  } catch {
    return null; // package not installed (pre-wiring checkouts / partial envs)
  }
}

/** Pure resolution chain (exported for tests). */
export function resolveBinary(name: string, envValue: string, packagedPath: string | null): string {
  if (envValue) return envValue;
  const onPath = Bun.which(name);
  if (onPath) return onPath;
  if (packagedPath) return packagedPath;
  return name;
}

export function resolveFfmpegPath(): string {
  return resolveBinary('ffmpeg', process.env.FFMPEG_PATH ?? '', packaged('ffmpeg'));
}

export function resolveFfprobePath(): string {
  return resolveBinary('ffprobe', process.env.FFPROBE_PATH ?? '', packaged('ffprobe'));
}
