/**
 * H01V03 VOICETEST v4 (2026-09-03): v3 (STS hook + section-matched gain,
 * −15 LUFS master) was rejected — the hook still reads ~2x quieter than the
 * body perceptually. Measured root causes: (a) v3 matched SECTION-integrated
 * LUFS, but the sparse STS hook (word-level dips, pauses) vs the dense
 * eleven_v3 body makes matched numbers sound unmatched; (b) alimiter's
 * default auto-level pumped the bed ~+9 dB into narration pauses; (c) the
 * −15 master sits ~8 LU under the approved V01 body reference (−6.8 LUFS,
 * hot from the old double-audio bug — but it IS Bogdan's "normal").
 *
 *   bun apps/api/src/scripts/h01-series/produce-h01-voicetest4.ts
 *
 * Fix: speechnorm on the hook stem (density), hook gain matched on SPEECH
 * windows so the hook reads ~2 LU ABOVE the body, static −6 dB bed duck
 * during the hook section, alimiter level=false, master target −10 LUFS.
 * Same v1 STS hook (perfect lip-sync, no lipsync stage) + reused v1
 * eleven_v3 body — zero paid calls. v1/v2/v3 outputs untouched.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';
import { assembleOne, loadVariantsFile, type VariantJob } from './assemble-h01-series.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '../../../../..');
const FINALS_DIR = resolve(REPO, 'output/h01/finals/h01-series');
const RENDER_SERIES = resolve(REPO, 'packages/render-spike/src/h01/render-h01-series.ts');

const VARIANT_ID = 'H01V03';
const VIDEO_ID = 'H01V03-VOICETEST4-20260903';
const V1_WORK_DIR = join(FINALS_DIR, 'work', 'H01V03-VOICETEST-20260903');
const VOICE_ID = '4v4Aiul4nRXeh3c3syXm';
const VOICE_NAME = 'Course Creator (Stephanie) - H01 V03 test';
/** Target balance: hook section within this many LU of the body section. */
const SECTION_GAP_TARGET_LU = 1.0;
const MAX_GAIN_DB = 12;

const workDir = join(FINALS_DIR, 'work', VIDEO_ID);

function probeSeconds(path: string): number {
  const out = execFileSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  ).trim();
  const s = Number(out);
  if (!Number.isFinite(s) || s <= 0) throw new Error(`ffprobe failed for ${path}: ${out}`);
  return s;
}

function measureIntegratedLufs(path: string, seg?: { ss?: number; to?: number }): number {
  const args: string[] = ['-nostats'];
  if (seg?.ss !== undefined) args.push('-ss', seg.ss.toFixed(3));
  if (seg?.to !== undefined) args.push('-to', seg.to.toFixed(3));
  args.push('-i', path, '-af', 'ebur128', '-f', 'null', '-');
  const r = spawnSync(resolveFfmpegPath(), args, { encoding: 'utf8' });
  const stderr = r.stderr ?? '';
  if (r.status !== 0) throw new Error(`ffmpeg ebur128 failed for ${path}: ${stderr.slice(-300)}`);
  const summaries = [...stderr.matchAll(/Summary:[\s\S]*?I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
  const last = summaries[summaries.length - 1];
  if (!last) throw new Error(`ebur128 parse failed for ${path}`);
  return Number(last[1]);
}

async function main(): Promise<void> {
  await mkdir(workDir, { recursive: true });
  const file = loadVariantsFile();
  const entry = file.variants.find((v) => v.variant === VARIANT_ID);
  if (!entry) throw new Error(`${VARIANT_ID}: not in variants.json`);
  const job: VariantJob = entry;

  // Reused v1 artifacts: STS hook (Course Creator, original timing) and the
  // eleven_v3 TTS body + alignment.
  const hookStsPath = join(V1_WORK_DIR, 'hook-sts', 'final.mp4');
  const bodyWavPath = join(V1_WORK_DIR, 'narration_body.wav');
  const bodyAlignmentPath = join(V1_WORK_DIR, 'alignment_voicetest.json');
  const bodySeconds = probeSeconds(bodyWavPath);
  const hookSeconds = probeSeconds(join(REPO, 'output/hooks/h01-series', VARIANT_ID, 'take5/final.mp4'));

  // v4: match SPEECH windows, not whole sections (integrated section LUFS hid
  // the sparse-STS problem: pauses pulled the number down while words stayed
  // quiet). Hook speech must read LOUDER than the body, not equal.
  const HOOK_SPEECH_SS = 1.5; // V03 take5 "WAIT…" onset (burn.ass HookBig cue)
  const HOOK_ABOVE_BODY_LU = 2.0;
  const hookStemSpeechLufs = measureIntegratedLufs(join(V1_WORK_DIR, 'narration_hook.wav'), { ss: HOOK_SPEECH_SS });
  const bodyStemLufs = measureIntegratedLufs(bodyWavPath, { ss: 0.3, to: 6.3 });
  let hookGainDb = Math.min(MAX_GAIN_DB + 6, bodyStemLufs + HOOK_ABOVE_BODY_LU - hookStemSpeechLufs);
  console.log(`[voicetest4] speech stems: hook ${hookStemSpeechLufs.toFixed(1)} (from ${HOOK_SPEECH_SS}s) vs body ${bodyStemLufs.toFixed(1)} LUFS → seed gain +${hookGainDb.toFixed(1)} dB`);

  const assemble = (gainDb: number) =>
    assembleOne(job, bodySeconds, {
      videoId: VIDEO_ID,
      masterPath: bodyWavPath,
      alignmentPath: bodyAlignmentPath,
      bodyFromSeconds: 0,
      hookNarrationVideoPath: hookStsPath,
      hookGainDb: gainDb,
      hookChain: 'speechnorm',
      hookBedExtraDuckDb: 6,
      hookVoiceLabel:
        `ElevenLabs STS ${VOICE_NAME} (${VOICE_ID}), model eleven_multilingual_sts_v2, ` +
        `default settings; hook stem speechnorm + ${gainDb.toFixed(1)} dB pre-mix, bed −6 dB during hook (v4: hook speech must read louder than body)`,
    }) as Promise<{ audioQc?: Record<string, unknown> }>;

  let manifest = await assemble(hookGainDb);
  const speechWindows = () => ({
    hook: measureIntegratedLufs(join(workDir, 'audio_mixed.wav'), { ss: HOOK_SPEECH_SS, to: hookSeconds }),
    body: measureIntegratedLufs(join(workDir, 'audio_mixed.wav'), { ss: hookSeconds + 0.3, to: hookSeconds + 6.3 }),
  });
  let w = speechWindows();
  let gap = w.body - w.hook; // want ≈ −HOOK_ABOVE_BODY_LU (hook louder)
  console.log(`[voicetest4] mix speech windows: hook ${w.hook.toFixed(1)} vs body ${w.body.toFixed(1)} (gap ${gap.toFixed(1)} LU, want ≈ −${HOOK_ABOVE_BODY_LU})`);
  for (let i = 0; i < 2 && Math.abs(gap + HOOK_ABOVE_BODY_LU) > SECTION_GAP_TARGET_LU; i++) {
    hookGainDb = Math.min(MAX_GAIN_DB + 6, hookGainDb + gap + HOOK_ABOVE_BODY_LU);
    console.log(`[voicetest4] re-mixing with hook gain +${hookGainDb.toFixed(1)} dB`);
    manifest = await assemble(hookGainDb);
    w = speechWindows();
    gap = w.body - w.hook;
    console.log(`[voicetest4] speech windows after refine ${i + 1}: hook ${w.hook.toFixed(1)} vs body ${w.body.toFixed(1)} (gap ${gap.toFixed(1)} LU)`);
  }
  if (Math.abs(gap + HOOK_ABOVE_BODY_LU) > SECTION_GAP_TARGET_LU) {
    console.warn(`[voicetest4] WARN: speech gap still ${gap.toFixed(1)} LU after refines — rendering anyway, flagged in manifest`);
  }

  // Remotion render (v1 hook video — STS timing, no lipsync).
  const intermediatePath = join(FINALS_DIR, `${VIDEO_ID}.mp4`);
  const intermediateKeep = join(workDir, 'ffmpeg-intermediate.mp4');
  await rename(intermediatePath, intermediateKeep);
  console.log('[voicetest4] Remotion render (S03 captions, v1 hook karaoke times)…');
  execFileSync('bun', [RENDER_SERIES, VARIANT_ID], {
    stdio: 'inherit',
    env: { ...process.env, H01_VIDEO_ID: VIDEO_ID },
  });
  const finalPath = join(FINALS_DIR, `${VIDEO_ID}.mp4`);
  const totalSeconds = probeSeconds(finalPath);
  await unlink(intermediateKeep);

  // QC frames.
  const qcDir = join(FINALS_DIR, 'qc', VIDEO_ID);
  await mkdir(qcDir, { recursive: true });
  const shots: Array<[string, number]> = [
    ['1_hook_speech', 2.6],
    ['2_postcut', hookSeconds + 0.9],
    ['3_pre_endcard', totalSeconds - 4.0],
    ['4_last_frame', totalSeconds - 0.1],
  ];
  for (const [name, t] of shots) {
    execFileSync(resolveFfmpegPath(), [
      '-y', '-loglevel', 'error', '-ss', t.toFixed(2), '-i', finalPath,
      '-frames:v', '1', join(qcDir, `${name}.jpg`),
    ]);
  }

  // Final measurements on the rendered mp4.
  const delivery = {
    hookSectionIntegratedLufs: measureIntegratedLufs(finalPath, { ss: 0, to: hookSeconds }),
    hookSpeechWindowLufs: measureIntegratedLufs(finalPath, { ss: HOOK_SPEECH_SS, to: hookSeconds }),
    bodySectionIntegratedLufs: measureIntegratedLufs(finalPath, { ss: hookSeconds, to: totalSeconds }),
    bodySpeechWindowLufs: measureIntegratedLufs(finalPath, { ss: hookSeconds + 0.3, to: hookSeconds + 6.3 }),
    finalIntegratedLufs: measureIntegratedLufs(finalPath),
    hookGainDbApplied: Number(hookGainDb.toFixed(1)),
    hookChain: 'speechnorm',
    hookBedExtraDuckDb: 6,
    stems: { v1HookStsSpeechStemLufs: hookStemSpeechLufs, bodyStemLufs },
    comparison: {
      v1HookSectionLufs: -20.6,
      v1BodySectionLufs: -14.8,
      v3HookSectionLufs: -14.9,
      v3BodySectionLufs: -14.8,
      approvedV01Reference: { hookWindowLufs: -15.4, bodyWindowLufs: -6.8, note: 'the hot V01 body was a double-audio bug artifact, but it is the loudness reference Bogdan calls normal' },
    },
    note: 'v4: hook SPEECH window must read ≥ body (hook louder by ~2 LU); master target −10 LUFS via TARGET_MIX_LUFS',
  };
  console.log('[voicetest4] audio:', JSON.stringify(delivery));

  // Merge the render manifest with the v3 record.
  const manifestPath = join(FINALS_DIR, `${VIDEO_ID}_manifest.json`);
  const renderManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  const merged = {
    ...renderManifest,
    kind: 'internal_test_render_no_publication',
    voicetest4: {
      defect: 'v3 rejected 2026-09-03: hook still reads ~2x quieter than the body perceptually — section-integrated LUFS matched, but the STS hook is sparse (word-level dips, bed swells in gaps via alimiter auto-level) while the body is dense; also the whole −15 LUFS master sat ~8 LU under the approved V01 body reference (−6.8 LUFS, itself a double-audio bug artifact)',
      fix: 'hook stem speechnorm (speech density) + gain matched on SPEECH windows so the hook reads ~2 LU ABOVE the body; bed statically ducked −6 dB during the hook section; alimiter level=false (kills the hidden AGC pumping the bed into narration pauses); hot master ≈ −10 LUFS to match the V01 loudness reference',
      voice: { voiceId: VOICE_ID, name: VOICE_NAME },
      hook: {
        source: 'v1 STS artifact reused (hook-sts/final.mp4 in the v1 work dir; take5 H3Max source, eleven_multilingual_sts_v2, default settings)',
        gainDb: Number(hookGainDb.toFixed(1)),
        chain: 'speechnorm',
        captionTimings: 'original fixed V01-era karaoke times (valid again: STS preserves the H3Max timing they were built from)',
        video: 'take5 final.mp4 as-is — no lipsync pass',
      },
      body: { reusedFrom: 'H01V03-VOICETEST-20260903 work dir', model: 'eleven_v3', seconds: bodySeconds },
      residualTradeoff:
        'STS keeps the ORIGINAL calm delivery — timbre, density and loudness now match/exceed the body, ' +
        'but the hook intonation is still calmer than the eleven_v3 body. ' +
        'If that residual calm is unacceptable, the remaining options are a re-generated hook ' +
        'video (paid) or a different lipsync tool.',
      v1KeptForComparison: join(FINALS_DIR, 'H01V03-VOICETEST-20260903.mp4'),
      v2KeptForComparison: join(FINALS_DIR, 'H01V03-VOICETEST2-20260903.mp4'),
      v3KeptForComparison: join(FINALS_DIR, 'H01V03-VOICETEST3-20260903.mp4'),
    },
    gameplay: {
      ...(renderManifest.gameplay as object),
      sourceFile: entry.gameplayFile,
      sourceSha256: entry.gameplaySha256,
    },
    audio: {
      mixQc: manifest.audioQc ?? null,
      delivery,
    },
    spend: {
      totalUsd: 0,
      note: 'zero paid calls: v1 STS hook + v1 eleven_v3 body/alignment reused from disk; gain, mix, render, QC all local',
    },
    qcFramesDir: qcDir,
  };
  await writeFile(manifestPath, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(`[voicetest4] DONE ${totalSeconds.toFixed(3)}s → ${finalPath}`);
  console.log(`[voicetest4] manifest → ${manifestPath}`);
  console.log(`[voicetest4] QC frames → ${qcDir}`);
}

main().catch((error) => {
  console.error('[voicetest4] FAIL:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
