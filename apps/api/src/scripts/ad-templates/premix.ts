/** Template premix: narration + sidechain-ducked gameplay bed → audio_mixed.wav.
 *  Chain ported from assemble-h01-series.ts (V03 voicetest4 recipe, locked by
 *  Bogdan 2026-09-03): measured bed gain (bed = narration − 9 LU pre-duck),
 *  sidechaincompress, amix, alimiter level=false, then a correction pass toward
 *  −10 LUFS integrated (±1 LU). T1 differences: no hook section (no hookChain /
 *  hook duck), no locked variants — the measured-gain path always runs.
 *  Remotion has no sidechain compressor — this artifact is the composition's
 *  only audio input. */
import { spawnSync } from 'node:child_process';
import { renameSync } from 'node:fs';
import { resolveFfmpegPath } from '../../providers/ffmpeg-bin.ts';

export const TARGET_MIX_LUFS = -10;
export const MIX_TOLERANCE_LU = 1.0;
export const BED_BELOW_NARRATION_LU = 9;
/** The H01 recipe was calibrated on masters sitting ≈ −19 LUFS integrated;
 *  STS output can come in much quieter (observed −22.8), which makes the
 *  master correction asymptote above target fighting the limiter. Normalize
 *  the narration here first so the mix stage stays in the calibrated zone. */
export const NARRATION_TARGET_LUFS = -19;

/** Peak ceiling kept on the narration so the master correction has room to
 *  work (observed on T1-TEST2: a static +5.3 dB normalization slammed TP to
 *  −0.4 dBFS and NO downstream gain could raise integrated loudness — every
 *  boost just hit the limiter). */
export const NARRATION_TP_CEILING_DBFS = -3;

/** The narration needs (re)normalization when its integrated level is off the
 *  calibrated zone OR its true peak already slams the ceiling. */
export function needsNarrationNormalization(m: { i: number; truePeakDbfs: number }): boolean {
  return (
    Math.abs(m.i - NARRATION_TARGET_LUFS) > MIX_TOLERANCE_LU ||
    m.truePeakDbfs > NARRATION_TP_CEILING_DBFS
  );
}

function runFfmpeg(args: string[]): void {
  const r = spawnSync(resolveFfmpegPath(), args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${(r.stderr ?? '').slice(-500)}`);
}

/** Integrated LUFS + LRA + true peak via ebur128=peak=true.
 *  Verbatim copy of measureLoudness() in assemble-h01-series.ts. */
export function measureLoudness(
  path: string,
  seg?: { ss?: number; to?: number },
): { i: number; lra: number; truePeakDbfs: number } {
  const args: string[] = ['-nostats'];
  if (seg?.ss !== undefined) args.push('-ss', seg.ss.toFixed(3));
  if (seg?.to !== undefined) args.push('-to', seg.to.toFixed(3));
  args.push('-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-');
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

/** Bed gain so the bed sits bedBelowNarrationLu under the narration (pre-duck). */
export function computeBedGainDb(
  bedLufs: number,
  narrationLufs: number,
  bedBelowNarrationLu = BED_BELOW_NARRATION_LU,
): number {
  // H01 locked clamps: boost capped at +12 dB (noise floor), cut at -30 dB.
  return Math.min(12, Math.max(-30, narrationLufs - bedBelowNarrationLu - bedLufs));
}

/** filter_complex for: [0]=narration wav, [1]=gameplay mp4 → [out] mixed. */
export function buildPremixFilter(args: {
  bedStartSec: number;
  totalSec: number;
  bedGainDb: number;
}): string {
  const t = args.totalSec.toFixed(3);
  const fadeStart = Math.max(0, args.totalSec - 0.4).toFixed(3);
  return [
    `[1:a]aresample=48000,pan=mono|c0=0.5*c0+0.5*c1,volume=${args.bedGainDb.toFixed(2)}dB,` +
      `atrim=start=${args.bedStartSec.toFixed(3)},asetpts=PTS-STARTPTS,apad,atrim=0:${t},` +
      `afade=t=out:st=${fadeStart}:d=0.4[bed]`,
    '[bed][0:a]sidechaincompress=threshold=0.015:ratio=10:attack=15:release=500:makeup=1[ducked]',
    '[0:a][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=false[out]',
  ].join(';');
}

/** Narration + gameplay bed → outPath (48k mono pcm). Returns the measured
 *  integrated LUFS of the result; a correction pass re-runs when off target. */
export function premix(opts: {
  narrationPath: string;
  gameplayPath: string;
  gameplayStartSec: number;
  totalSec: number;
  outPath: string;
}): { i: number } {
  let narrationM = measureLoudness(opts.narrationPath);
  if (needsNarrationNormalization(narrationM)) {
    // Normalize the narration in place with loudnorm (dynamic EBU R128) —
    // NEVER a static volume boost: it slams the true peak into the ceiling
    // and no downstream gain can then raise integrated loudness (T1-TEST2).
    // TP ceiling −3 dBFS keeps headroom for the master correction.
    const tmp = `${opts.narrationPath}.norm.wav`;
    runFfmpeg([
      '-y',
      '-loglevel',
      'error',
      '-i',
      opts.narrationPath,
      '-af',
      `loudnorm=I=${NARRATION_TARGET_LUFS}:TP=${NARRATION_TP_CEILING_DBFS}:LRA=11`,
      '-ar',
      '48000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      tmp,
    ]);
    renameSync(tmp, opts.narrationPath);
    narrationM = measureLoudness(opts.narrationPath);
    console.log(
      `[premix] narration normalized (loudnorm) → ${narrationM.i.toFixed(1)} LUFS, TP ${narrationM.truePeakDbfs.toFixed(1)} dBFS`,
    );
  }
  const narration = narrationM.i;
  const bed = measureLoudness(opts.gameplayPath, {
    ss: opts.gameplayStartSec,
    to: opts.gameplayStartSec + opts.totalSec,
  }).i;
  const bedGainDb = computeBedGainDb(bed, narration);
  console.log(
    `[premix] narration ${narration.toFixed(1)} LUFS, bed ${bed.toFixed(1)} LUFS → bed gain ${bedGainDb.toFixed(2)} dB`,
  );

  const filter = buildPremixFilter({
    bedStartSec: opts.gameplayStartSec,
    totalSec: opts.totalSec,
    bedGainDb,
  });
  // Stage under a temp name and publish only after the loudness check passes —
  // a partial artifact from a failed run must not be reused as "done" by the
  // orchestrator's idempotency (observed 2026-09-05 on T1-TEST: a −11.1 LUFS
  // mix from a thrown run got reused).
  const staging = `${opts.outPath}.stage.wav`;
  runFfmpeg([
    '-y',
    '-loglevel',
    'error',
    '-i',
    opts.narrationPath,
    '-i',
    opts.gameplayPath,
    '-filter_complex',
    filter,
    '-map',
    '[out]',
    '-ar',
    '48000',
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    staging,
  ]);

  // Correction pass is iterative, two modes by gap size:
  //  - small gap (<=3 LU): the locked H01 volume+alimiter step (gentle,
  //    preserves the recipe's sound for in-zone inputs);
  //  - large gap: a static boost asymptotes against the peak limiter
  //    (observed on T1-TEST2: mix at -19, +9 LU needed, stalled at -11.6) —
  //    use loudnorm (EBU R128 dynamic normalization), which is built to hit
  //    an integrated target and converges where static volume cannot.
  let mix = measureLoudness(staging).i;
  for (let pass = 0; pass < 4 && Math.abs(mix - TARGET_MIX_LUFS) > MIX_TOLERANCE_LU; pass++) {
    const gap = TARGET_MIX_LUFS - mix;
    // H01 locked clamp: a single volume step stays capped at ±12 dB.
    const af =
      Math.abs(gap) > 3
        ? `loudnorm=I=${TARGET_MIX_LUFS}:TP=-1.5:LRA=11,alimiter=limit=0.95:level=false`
        : `volume=${Math.min(12, Math.max(-12, gap)).toFixed(2)}dB,alimiter=limit=0.95:level=false`;
    console.log(
      `[premix] mix ${mix.toFixed(1)} LUFS off target ${TARGET_MIX_LUFS} — correcting (${af})`,
    );
    const tmp = `${opts.outPath}.corr.wav`;
    runFfmpeg([
      '-y',
      '-loglevel',
      'error',
      '-i',
      staging,
      '-af',
      af,
      '-ar',
      '48000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      tmp,
    ]);
    renameSync(tmp, staging);
    mix = measureLoudness(staging).i;
  }
  if (Math.abs(mix - TARGET_MIX_LUFS) > MIX_TOLERANCE_LU) {
    throw new Error(
      `premix loudness still off target after 4 correction passes: ${mix.toFixed(1)} LUFS`,
    );
  }
  renameSync(staging, opts.outPath);
  console.log(`[premix] done: ${mix.toFixed(1)} LUFS → ${opts.outPath}`);
  return { i: mix };
}
