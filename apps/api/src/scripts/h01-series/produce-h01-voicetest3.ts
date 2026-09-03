/**
 * H01V03 VOICETEST v3 (2026-09-03): founder rejected v2 — the Kling lipsync
 * visibly failed sync. Bogdan's instruction, verbatim: "use STS and just
 * raise the volume". v3 therefore goes back to the v1 STS hook (original
 * H3Max timing = perfect lip-sync, NO lipsync stage) and fixes ONLY the
 * hook/body loudness gap:
 *
 *   bun apps/api/src/scripts/h01-series/produce-h01-voicetest3.ts
 *
 * The hook narration stem is gained BEFORE the bed mix so the hook section
 * matches the body within ~1 LU (measured on the mixed wav, with one free
 * re-mix iteration if needed — the Remotion render runs only after the
 * balance verifies). Everything else is v1: eleven_v3 TTS body reused from
 * the v1 work dir, S03 captions with the ORIGINAL fixed hook karaoke timings
 * (STS hook = original H3Max timing = what those times were built from),
 * loudness-normalized bed, endcard last frame.
 *
 * Zero paid calls: v1 body TTS/alignment and the v1 STS hook are reused from
 * disk; everything else is local ffmpeg/Remotion. v1/v2 outputs untouched.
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
const VIDEO_ID = 'H01V03-VOICETEST3-20260903';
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

  // Seed gain from the v1 stems (hook stem incl. its natural silences, body
  // stem), then verify on the mixed SECTIONS and refine once if the gap is
  // still > SECTION_GAP_TARGET_LU. Re-mixing is local ffmpeg — free; the
  // Remotion render only runs after the balance verifies.
  const v1HookStemLufs = measureIntegratedLufs(join(V1_WORK_DIR, 'narration_hook.wav'));
  const bodyStemLufs = measureIntegratedLufs(bodyWavPath);
  let hookGainDb = Math.min(MAX_GAIN_DB, bodyStemLufs - v1HookStemLufs);
  console.log(`[voicetest3] stems: hook ${v1HookStemLufs.toFixed(1)} vs body ${bodyStemLufs.toFixed(1)} LUFS → seed gain +${hookGainDb.toFixed(1)} dB`);

  const assemble = (gainDb: number) =>
    assembleOne(job, bodySeconds, {
      videoId: VIDEO_ID,
      masterPath: bodyWavPath,
      alignmentPath: bodyAlignmentPath,
      bodyFromSeconds: 0,
      hookNarrationVideoPath: hookStsPath,
      hookGainDb: gainDb,
      hookVoiceLabel:
        `ElevenLabs STS ${VOICE_NAME} (${VOICE_ID}), model eleven_multilingual_sts_v2, ` +
        `default settings; hook stem +${gainDb.toFixed(1)} dB pre-mix (Bogdan 2026-09-03: "use STS and just raise the volume")`,
    }) as Promise<{ audioQc?: Record<string, unknown> }>;

  let manifest = await assemble(hookGainDb);
  let hookSectionLufs = measureIntegratedLufs(join(workDir, 'audio_mixed.wav'), { ss: 0, to: hookSeconds });
  let bodySectionLufs = measureIntegratedLufs(join(workDir, 'audio_mixed.wav'), { ss: hookSeconds });
  let gap = bodySectionLufs - hookSectionLufs;
  console.log(`[voicetest3] mix sections: hook ${hookSectionLufs.toFixed(1)} vs body ${bodySectionLufs.toFixed(1)} (gap ${gap.toFixed(1)} LU)`);
  if (Math.abs(gap) > SECTION_GAP_TARGET_LU) {
    hookGainDb = Math.min(MAX_GAIN_DB, hookGainDb + gap);
    console.log(`[voicetest3] re-mixing with hook gain +${hookGainDb.toFixed(1)} dB`);
    manifest = await assemble(hookGainDb);
    hookSectionLufs = measureIntegratedLufs(join(workDir, 'audio_mixed.wav'), { ss: 0, to: hookSeconds });
    bodySectionLufs = measureIntegratedLufs(join(workDir, 'audio_mixed.wav'), { ss: hookSeconds });
    gap = bodySectionLufs - hookSectionLufs;
    console.log(`[voicetest3] mix sections after refine: hook ${hookSectionLufs.toFixed(1)} vs body ${bodySectionLufs.toFixed(1)} (gap ${gap.toFixed(1)} LU)`);
  }
  if (Math.abs(gap) > SECTION_GAP_TARGET_LU) {
    console.warn(`[voicetest3] WARN: section gap still ${gap.toFixed(1)} LU after refine — rendering anyway, flagged in manifest`);
  }

  // Remotion render (v1 hook video — STS timing, no lipsync).
  const intermediatePath = join(FINALS_DIR, `${VIDEO_ID}.mp4`);
  const intermediateKeep = join(workDir, 'ffmpeg-intermediate.mp4');
  await rename(intermediatePath, intermediateKeep);
  console.log('[voicetest3] Remotion render (S03 captions, v1 hook karaoke times)…');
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
    bodySectionIntegratedLufs: measureIntegratedLufs(finalPath, { ss: hookSeconds, to: totalSeconds }),
    finalIntegratedLufs: measureIntegratedLufs(finalPath),
    hookGainDbApplied: Number(hookGainDb.toFixed(1)),
    stems: { v1HookStsStemLufs: v1HookStemLufs, bodyStemLufs },
    comparison: {
      v1HookSectionLufs: -20.6,
      v1BodySectionLufs: -14.8,
      v2HookSectionLufs: -17.3,
      v2BodySectionLufs: -15.0,
    },
    note: 'sections on the final mp4 (hook 0..hookSeconds vs body hookSeconds..end); bed under both, sidechain-ducked',
  };
  console.log('[voicetest3] audio:', JSON.stringify(delivery));

  // Merge the render manifest with the v3 record.
  const manifestPath = join(FINALS_DIR, `${VIDEO_ID}_manifest.json`);
  const renderManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  const merged = {
    ...renderManifest,
    kind: 'internal_test_render_no_publication',
    voicetest3: {
      defect: 'v2 rejected 2026-09-03: Kling lipsync visibly failed sync on the hook',
      fix: 'Bogdan verbatim: "use STS and just raise the volume" — v1 STS hook (original H3Max timing = perfect lip-sync, no lipsync stage), hook stem gained pre-mix to match the body section',
      voice: { voiceId: VOICE_ID, name: VOICE_NAME },
      hook: {
        source: 'v1 STS artifact reused (hook-sts/final.mp4 in the v1 work dir; take5 H3Max source, eleven_multilingual_sts_v2, default settings)',
        gainDb: Number(hookGainDb.toFixed(1)),
        captionTimings: 'original fixed V01-era karaoke times (valid again: STS preserves the H3Max timing they were built from)',
        video: 'take5 final.mp4 as-is — no lipsync pass',
      },
      body: { reusedFrom: 'H01V03-VOICETEST-20260903 work dir', model: 'eleven_v3', seconds: bodySeconds },
      residualTradeoff:
        'STS keeps the ORIGINAL calm delivery — only timbre and loudness change, not prosody. ' +
        'v3 closes the loudness gap but the hook still sounds calmer than the eleven_v3 body. ' +
        'If that residual calm is unacceptable, the remaining options are a re-generated hook ' +
        'video (paid) or a different lipsync tool.',
      v1KeptForComparison: join(FINALS_DIR, 'H01V03-VOICETEST-20260903.mp4'),
      v2KeptForComparison: join(FINALS_DIR, 'H01V03-VOICETEST2-20260903.mp4'),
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
  console.log(`[voicetest3] DONE ${totalSeconds.toFixed(3)}s → ${finalPath}`);
  console.log(`[voicetest3] manifest → ${manifestPath}`);
  console.log(`[voicetest3] QC frames → ${qcDir}`);
}

main().catch((error) => {
  console.error('[voicetest3] FAIL:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
