/**
 * H01V03 VOICETEST producer (Bogdan GO 2026-09-03, feedback doc items 1+2+3):
 *
 *   bun apps/api/src/scripts/h01-series/produce-h01-voicetest.ts
 *
 * One TEST render of H01V03 with three approved changes, nothing else touched:
 *   1. Voice: body narration via direct ElevenLabs TTS (eleven_v3 + emotional
 *      audio tags) in the "Course Creator (Stephanie)" voice; hook re-voiced
 *      into the SAME voice via the existing STS stage (timing/lip-sync kept).
 *      Fallback model: eleven_multilingual_v2 (style settings) if eleven_v3
 *      is not available on the account. Which model ran is recorded.
 *   2. Audio: the bed is loudness-normalized per variant in
 *      assemble-h01-series.ts (bed ≈ narration − 9 LU, sidechain kept, final
 *      mix corrected toward −15 LUFS) + measured audio QC in the manifest.
 *   3. Captions: preset S03 ("Meme uppercase", purple highlight) via
 *      variants.json presetId — see style-presets.ts hypothesis.
 *
 * Output: output/h01/finals/h01-series/H01V03-VOICETEST-20260903.mp4 +
 * manifest + qc/ frames. Existing H01V01..V05 finals are NOT touched (V01 is
 * locked; no other variant is assembled/rendered here).
 *
 * Idempotent: ElevenLabs artifacts (TTS mp3/wav, forced alignment, STS hook)
 * are reused if already on disk — re-running costs $0.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';
import { stsRevoice } from '../hook-conveyor/stages/revoice.ts';
import { loadEnvChain, required } from '../hook-conveyor/util.ts';
import { detectEndcard } from './detect-endcard.ts';
import {
  assembleOne,
  loadVariantsFile,
  VARIANTS_PATH,
  type VariantJob,
} from './assemble-h01-series.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '../../../../..');
const FINALS_DIR = resolve(REPO, 'output/h01/finals/h01-series');
const RENDER_SERIES = resolve(REPO, 'packages/render-spike/src/h01/render-h01-series.ts');
const GAMEPLAY_DIR =
  'G:/.shortcut-targets-by-id/1ObsEjvyxa_o6nMcSVgy_c3qXI2RGusDK/UGC_Tiktok/02_WORK/TIKTOK-001_US_AUDIENCE_VALIDATION/inputs/gameplay_references/GPREF-001_FREECASH_LEGACY_FINALS/originals';

const VARIANT_ID = 'H01V03';
const VIDEO_ID = 'H01V03-VOICETEST-20260903';
const VOICE_ID = '4v4Aiul4nRXeh3c3syXm';
const VOICE_NAME = 'Course Creator (Stephanie) - H01 V03 test';
const API_BASE = 'https://api.elevenlabs.io/v1';

/** Exact locked body text (2026-09-01 finals; the "Ad: ..." sentence stays
 *  REMOVED per Bogdan 2026-09-01 16:08). Tags are the only addition. */
const BODY_TEXT_PLAIN =
  'This is Freecash, a rewards platform with available games, surveys, app tests, and offers.\n' +
  'Rewards vary, so read each task.\n' +
  'Follow to see what our test finds.';
const BODY_TEXT_V3 =
  '[excited] This is Freecash, a rewards platform with available games, surveys, app tests, and offers.\n' +
  '[curious] Rewards vary, so read each task.\n' +
  '[excited] Follow to see what our test finds.';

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

/** Integrated LUFS via ebur128 (same parser as assemble-h01-series). */
function measureIntegratedLufs(path: string): number {
  const r = spawnSync(resolveFfmpegPath(), ['-nostats', '-i', path, '-af', 'ebur128', '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  const stderr = r.stderr ?? '';
  if (r.status !== 0) throw new Error(`ffmpeg ebur128 failed for ${path}: ${stderr.slice(-300)}`);
  const summaries = [...stderr.matchAll(/Summary:[\s\S]*?I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
  const last = summaries[summaries.length - 1];
  if (!last) throw new Error(`ebur128 parse failed for ${path}`);
  return Number(last[1]);
}

async function elevenFetch(path: string, init: RequestInit): Promise<Response> {
  const apiKey = required('ELEVENLABS_API_KEY');
  return fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'xi-api-key': apiKey, ...(init.headers ?? {}) },
  });
}

/** 1. The voice must be in My Voices (shared/community voice added by the
 *  account). Done once interactively on 2026-09-03; kept here as an
 *  idempotent guard so the render fails loudly if it ever disappears. */
async function ensureVoiceInAccount(): Promise<void> {
  const r = await elevenFetch(`/voices/${VOICE_ID}`, { method: 'GET' });
  if (r.ok) {
    console.log(`[voicetest] voice ${VOICE_ID} present in account`);
    return;
  }
  // Not in account: find public_owner_id via shared-voices search and add.
  const search = await elevenFetch(`/shared-voices?search=${encodeURIComponent('Course Creator')}&page_size=100`, { method: 'GET' });
  if (!search.ok) throw new Error(`shared-voices search HTTP ${search.status}`);
  const list = (await search.json()) as { voices?: Array<{ voice_id: string; public_owner_id: string; name: string }> };
  const match = (list.voices ?? []).find((v) => v.voice_id === VOICE_ID);
  if (!match) {
    throw new Error(
      `BLOCKED: voice ${VOICE_ID} not in account and not found in shared-voices search ` +
        `(${((list.voices ?? []).map((v) => v.voice_id).join(', '))}) — refusing to substitute another voice`,
    );
  }
  const add = await elevenFetch(`/voices/add/${match.public_owner_id}/${VOICE_ID}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ new_name: VOICE_NAME }),
  });
  if (!add.ok) throw new Error(`voices/add HTTP ${add.status}: ${(await add.text()).slice(0, 500)}`);
  console.log(`[voicetest] voice ${VOICE_ID} added to account as "${VOICE_NAME}"`);
}

async function characterCount(): Promise<number | null> {
  const r = await elevenFetch('/user/subscription', { method: 'GET' });
  if (!r.ok) return null;
  const j = (await r.json()) as { character_count?: number };
  return j.character_count ?? null;
}

/** 2. Body TTS. eleven_v3 + audio tags; fallback eleven_multilingual_v2 with
 *  style settings (tags are NOT sent to v2 — it would speak them aloud). */
async function ttsBody(): Promise<{ bodyWavPath: string; model: string; text: string }> {
  const metaPath = join(workDir, 'tts_body_meta.json');
  const bodyWavPath = join(workDir, 'narration_body.wav');
  if (existsSync(metaPath) && existsSync(bodyWavPath)) {
    const meta = JSON.parse(await readFile(metaPath, 'utf8')) as { model: string; text: string };
    console.log(`[voicetest] TTS body reused (${meta.model})`);
    return { bodyWavPath, model: meta.model, text: meta.text };
  }
  const attempts: Array<{ model: string; text: string; voiceSettings?: object }> = [
    { model: 'eleven_v3', text: BODY_TEXT_V3 },
    {
      model: 'eleven_multilingual_v2',
      text: BODY_TEXT_PLAIN,
      voiceSettings: { stability: 0.45, similarity_boost: 0.75, style: 0.4, use_speaker_boost: true },
    },
  ];
  let lastError = '';
  for (const attempt of attempts) {
    const r = await elevenFetch(`/text-to-speech/${VOICE_ID}?output_format=mp3_44100_192`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: attempt.text,
        model_id: attempt.model,
        ...(attempt.voiceSettings ? { voice_settings: attempt.voiceSettings } : {}),
      }),
    });
    if (!r.ok) {
      lastError = `${attempt.model}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`;
      console.warn(`[voicetest] TTS ${lastError} — trying next model`);
      continue;
    }
    const mp3Path = join(workDir, 'tts_body.mp3');
    await writeFile(mp3Path, new Uint8Array(await r.arrayBuffer()));
    execFileSync(resolveFfmpegPath(), [
      '-y', '-loglevel', 'error',
      '-i', mp3Path, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', bodyWavPath,
    ]);
    await writeFile(metaPath, `${JSON.stringify({
      model: attempt.model,
      text: attempt.text,
      plainText: BODY_TEXT_PLAIN,
      voiceId: VOICE_ID,
      createdAt: new Date().toISOString(),
    }, null, 2)}\n`);
    console.log(`[voicetest] TTS body done (${attempt.model}, ${probeSeconds(bodyWavPath).toFixed(2)}s)`);
    return { bodyWavPath, model: attempt.model, text: attempt.text };
  }
  throw new Error(`TTS failed on all models. Last: ${lastError}`);
}

/** Word-level timings for the new body via ElevenLabs forced alignment. */
async function forceAlign(bodyWavPath: string): Promise<string> {
  const alignmentPath = join(workDir, 'alignment_voicetest.json');
  if (existsSync(alignmentPath)) {
    console.log('[voicetest] forced alignment reused');
    return alignmentPath;
  }
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(await readFile(bodyWavPath))], { type: 'audio/wav' }), 'narration_body.wav');
  form.append('text', BODY_TEXT_PLAIN);
  const r = await elevenFetch('/forced-alignment', { method: 'POST', body: form });
  if (!r.ok) throw new Error(`forced-alignment HTTP ${r.status}: ${(await r.text()).slice(0, 500)}`);
  const j = (await r.json()) as Record<string, unknown>;
  // Normalize to the legacy alignment shape used by wordsFromAlignment().
  const src = (j.alignment ?? j) as Record<string, unknown>;
  let normalized: { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] };
  if (Array.isArray(src.characters) && typeof src.characters[0] === 'string') {
    normalized = src as unknown as typeof normalized;
  } else if (Array.isArray(src.characters)) {
    const chars = src.characters as Array<{ text: string; start: number; end: number }>;
    normalized = {
      characters: chars.map((c) => c.text),
      character_start_times_seconds: chars.map((c) => c.start),
      character_end_times_seconds: chars.map((c) => c.end),
    };
  } else {
    throw new Error(`forced-alignment: unexpected response shape (keys: ${Object.keys(j).join(', ')})`);
  }
  await writeFile(alignmentPath, `${JSON.stringify(normalized)}\n`);
  console.log(`[voicetest] forced alignment saved (${normalized.characters.length} chars)`);
  return alignmentPath;
}

async function main(): Promise<void> {
  await loadEnvChain(REPO);
  await mkdir(workDir, { recursive: true });
  const charsBefore = await characterCount();

  await ensureVoiceInAccount();

  // Body: TTS + alignment.
  const { bodyWavPath, model, text } = await ttsBody();
  const alignmentPath = await forceAlign(bodyWavPath);
  const bodySeconds = probeSeconds(bodyWavPath);

  // Hook: STS into the SAME voice (video untouched, timing preserved).
  const file = loadVariantsFile();
  const entry = file.variants.find((v) => v.variant === VARIANT_ID);
  if (!entry) throw new Error(`${VARIANT_ID}: not in variants.json`);
  const takeDir = resolve(REPO, 'output/hooks/h01-series', VARIANT_ID, `take${entry.take}`);
  const hookStsDir = join(workDir, 'hook-sts');
  const hookStsFinal = join(hookStsDir, 'final.mp4');
  if (existsSync(hookStsFinal)) {
    console.log('[voicetest] hook STS reused');
  } else {
    await mkdir(hookStsDir, { recursive: true });
    await stsRevoice({
      videoPath: join(takeDir, 'hook_h3max_source.mp4'),
      voiceId: VOICE_ID,
      outDir: hookStsDir,
    });
    console.log('[voicetest] hook STS done (voice', VOICE_ID + ')');
  }

  // Range: recompute end-aligned from the NEW body duration (V03 not locked).
  const { meta } = file;
  const segSeconds = bodySeconds + meta.playoutSeconds;
  const gameplayPath = `${GAMEPLAY_DIR}/${entry.gameplayFile}`;
  const det = detectEndcard(gameplayPath);
  const rangeEndSec = det.appearanceSec + meta.endcardTailSeconds;
  const rangeStartSec = rangeEndSec - segSeconds;
  const mmss = (sec: number): string => {
    const m = Math.floor(sec / 60);
    const s2 = sec - m * 60;
    return `${String(m).padStart(2, '0')}:${s2.toFixed(2).padStart(5, '0')}`;
  };
  entry.range = `${mmss(rangeStartSec)}-${mmss(rangeEndSec)}`;
  entry.rangeStartSec = Number(rangeStartSec.toFixed(3));
  entry.rangeEndSec = Number(rangeEndSec.toFixed(3));
  entry.rangeNote =
    `voicetest (2026-09-03, produce-h01-voicetest.ts): endcard @${det.appearanceSec.toFixed(2)}s ` +
    `(plateau diff ${det.plateauDiff.toFixed(1)}), T_end = +${meta.endcardTailSeconds}s tail = ${rangeEndSec.toFixed(2)}s, ` +
    `segment ${segSeconds.toFixed(3)}s = NEW TTS body ${bodySeconds.toFixed(3)}s (${model}, voice ${VOICE_ID}) ` +
    `+ ${meta.playoutSeconds}s playout. Ends on the source endcard.`;
  await writeFile(VARIANTS_PATH, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`[voicetest] range ${entry.range} (body ${bodySeconds.toFixed(2)}s vs old 12.476s)`);

  // Audio of the OLD approved mix, for the before/after table.
  const oldWorkDir = join(FINALS_DIR, 'work', 'H01V03-FINAL-20260901');
  const audioBefore = {
    note: 'old approved H01V03-FINAL-20260901 mix (fixed bed gain 0.42, Matilda STS body/hook)',
    oldFinalMp4IntegratedLufs: measureIntegratedLufs(join(FINALS_DIR, 'H01V03-FINAL-20260901-REMOTION-FULL.mp4')),
    oldMixWavIntegratedLufs: measureIntegratedLufs(join(oldWorkDir, 'audio_mixed.wav')),
    oldNarrationIntegratedLufs: measureIntegratedLufs(join(oldWorkDir, 'narration_full.wav')),
  };
  console.log('[voicetest] old mix:', JSON.stringify(audioBefore));

  // Assembly (new loudness-normalized bed + QC) and Remotion render.
  const job: VariantJob = entry;
  const assembleManifest = (await assembleOne(job, bodySeconds, {
    videoId: VIDEO_ID,
    masterPath: bodyWavPath,
    alignmentPath,
    bodyFromSeconds: 0,
    hookNarrationVideoPath: hookStsFinal,
    hookVoiceLabel: `ElevenLabs STS ${VOICE_NAME} (${VOICE_ID}), model eleven_multilingual_sts_v2, default settings`,
    extraManifest: {
      voicetest: {
        ttsModel: model,
        ttsTextWithTags: text,
        ttsPlainText: BODY_TEXT_PLAIN,
        bodySeconds,
        voiceId: VOICE_ID,
        voiceName: VOICE_NAME,
        hookStsVoiceId: VOICE_ID,
        hookStsModel: 'eleven_multilingual_sts_v2',
        hookStsSettings: 'stage defaults (stability 0.5, similarity_boost 0.75, style 0, speaker_boost on)',
      },
      audioBefore,
    },
  })) as { audioQc?: Record<string, unknown> };

  // assembleOne writes its intermediate ffmpeg-burned mp4 to
  // FINALS/<videoId>.mp4 — the SAME path the Remotion override renders to.
  // Keep it aside until the Remotion render replaces it, then delete.
  const intermediatePath = join(FINALS_DIR, `${VIDEO_ID}.mp4`);
  const intermediateKeep = join(workDir, 'ffmpeg-intermediate.mp4');
  await rename(intermediatePath, intermediateKeep);

  console.log('[voicetest] Remotion render (S03 captions)…');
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
  const hookSeconds = probeSeconds(hookStsFinal);
  const shots: Array<[string, number]> = [
    ['1_hook', 1.0],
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

  // Merge the render manifest with the full test record.
  const charsAfter = await characterCount();
  const creditsUsed =
    charsBefore !== null && charsAfter !== null ? charsAfter - charsBefore : null;
  const manifestPath = join(FINALS_DIR, `${VIDEO_ID}_manifest.json`);
  const renderManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  const merged = {
    ...renderManifest,
    kind: 'internal_test_render_no_publication',
    voicetest: {
      changes: [
        'voice: body TTS eleven_v3 (or fallback) + hook STS, one voice identity per video',
        'audio: bed loudness-normalized (bed ≈ narration − 9 LU) + mix corrected toward −15 LUFS',
        'captions: per-variant preset S03 (Meme uppercase) with hypothesis',
      ],
      voice: { voiceId: VOICE_ID, name: VOICE_NAME, addedToAccount: true, category: 'community→professional' },
      tts: { model, textWithTags: text, plainText: BODY_TEXT_PLAIN, bodySeconds },
      hook: {
        variant: VARIANT_ID,
        take: entry.take,
        stsVoiceId: VOICE_ID,
        stsModel: 'eleven_multilingual_sts_v2',
        stsSettings: 'stage defaults (stability 0.5, similarity_boost 0.75, style 0, speaker_boost on)',
        sourceVideo: join(takeDir, 'hook_h3max_source.mp4'),
      },
    },
    gameplay: {
      ...(renderManifest.gameplay as object),
      sourceFile: entry.gameplayFile,
      sourceSha256: entry.gameplaySha256,
      sourcePath: gameplayPath,
      rangeNote: entry.rangeNote,
    },
    audio: {
      before: audioBefore,
      after: assembleManifest.audioQc ?? null,
    },
    spend: {
      elevenlabsCharactersBefore: charsBefore,
      elevenlabsCharactersAfter: charsAfter,
      creditsUsed,
      estimatedUsd:
        creditsUsed !== null
          ? Number((creditsUsed * 0.0003).toFixed(4))
          : null,
      estimateNote:
        'credits = subscription character_count delta across TTS + forced alignment + STS; ' +
        'USD estimated at ~$0.30/1000 credits (paid-plan effective rate). Voice add itself is free.',
    },
    qcFramesDir: qcDir,
  };
  await writeFile(manifestPath, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(`[voicetest] DONE ${totalSeconds.toFixed(3)}s → ${finalPath}`);
  console.log(`[voicetest] manifest → ${manifestPath}`);
  console.log(`[voicetest] QC frames → ${qcDir}`);
  console.log(`[voicetest] credits used: ${creditsUsed ?? 'unknown'}`);
}

main().catch((error) => {
  console.error('[voicetest] FAIL:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
