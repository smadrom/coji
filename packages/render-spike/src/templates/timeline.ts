/** T1 timeline math + probed-asset validation (spec: "манифест валидируется
 *  до рендера: все файлы есть, ген-клип ≤ геймплея, fps/разрешение").
 *  Pure module — no fs/ffprobe here; probing lives in apps/api probe.ts. */
import type { VideoManifest } from './types.ts';

export interface ProbedVideo {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
}

export interface ProbedAssets {
  genClip: ProbedVideo;
  gameplay: ProbedVideo;
  endcard: ProbedVideo;
  /** Seconds of the final narration track (revoiced, or the draft when voiceId is null). */
  voSec: number;
}

export interface Timeline {
  totalFrames: number;
  /** Gen-clip overlay window: frames [0, genClipFrames). */
  genClipFrames: number;
  /** Endcard overlay window: frames [totalFrames - endcardFrames, totalFrames). */
  endcardFrames: number;
  /** Source frame where the gameplay underlay starts (OffthreadVideo startFrom). */
  gameplayStartFrame: number;
}

export function buildTimeline(input: {
  fps: number;
  voSec: number;
  genClipSec: number;
  endcardSec: number;
  gameplayStartSec: number;
}): Timeline {
  return {
    totalFrames: Math.round(input.voSec * input.fps),
    genClipFrames: Math.round(input.genClipSec * input.fps),
    endcardFrames: Math.max(1, Math.round(input.endcardSec * input.fps)),
    gameplayStartFrame: Math.round(input.gameplayStartSec * input.fps),
  };
}

const MIN_FPS = 24;

export function validateProbedAssets(m: VideoManifest, p: ProbedAssets): string[] {
  const errors: string[] = [];
  const videos = { genClip: p.genClip, gameplay: p.gameplay, endcard: p.endcard } as const;
  for (const [name, v] of Object.entries(videos)) {
    if (!Number.isFinite(v.durationSec) || v.durationSec <= 0) {
      errors.push(`${name}: invalid duration ${v.durationSec}`);
    }
    if (v.width <= 0 || v.height <= 0) {
      errors.push(`${name}: no video stream (got ${v.width}x${v.height})`);
    }
    if (Number.isFinite(v.fps) && v.fps > 0 && v.fps < MIN_FPS) {
      errors.push(`${name}: fps ${v.fps.toFixed(2)} below ${MIN_FPS}`);
    }
  }
  if (!Number.isFinite(p.voSec) || p.voSec <= 0) {
    errors.push(`narration: invalid duration ${p.voSec}`);
  }
  if (p.genClip.durationSec > p.gameplay.durationSec) {
    errors.push(
      `gen-clip (${p.genClip.durationSec.toFixed(2)}s) longer than gameplay (${p.gameplay.durationSec.toFixed(2)}s)`,
    );
  }
  const gameplayCover = p.gameplay.durationSec - m.slots.gameplayStartSec;
  if (gameplayCover < p.voSec) {
    errors.push(
      `gameplay from ${m.slots.gameplayStartSec}s covers ${gameplayCover.toFixed(2)}s, narration needs ${p.voSec.toFixed(2)}s`,
    );
  }
  if (p.genClip.durationSec + p.endcard.durationSec > p.voSec) {
    errors.push(
      `gen-clip + endcard (${(p.genClip.durationSec + p.endcard.durationSec).toFixed(2)}s) longer than narration (${p.voSec.toFixed(2)}s)`,
    );
  }
  return errors;
}
