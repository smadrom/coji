/**
 * H01V03 VOICETEST v2 (2026-09-03): founder rejected v1 — the HOOK was STS
 * from the H3Max source and kept its whisper-flat prosody, clashing with the
 * energetic eleven_v3 TTS body. Fix: the hook line is generated with the SAME
 * TTS voice/model/tags approach as the body, and the take5 hook VIDEO is
 * lipsynced (fal Kling LipSync audio-to-video) to the new audio.
 *
 *   bun apps/api/src/scripts/h01-series/produce-h01-voicetest2.ts
 *   PREPARE_ONLY=1 bun ...   # stop after lipsync + transcript QC (eyeball
 *                            # the hook before paying for the render path)
 *
 * Output: output/h01/finals/h01-series/H01V03-VOICETEST2-20260903.mp4 +
 * manifest + qc/ frames. H01V03-VOICETEST-20260903.mp4 is kept untouched for
 * comparison; the body narration artifacts (TTS + alignment) are REUSED from
 * the v1 work dir (identical body — only the hook changed).
 *
 * Idempotent: TTS/alignment/lipsync/QC artifacts are reused from disk.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveFfmpegPath, resolveFfprobePath } from '../../providers/ffmpeg-bin.ts';
import { lipsyncRevoice } from '../hook-conveyor/stages/lipsync.ts';
import { qcVideo } from '../hook-conveyor/stages/qc.ts';
import { loadEnvChain, required } from '../hook-conveyor/util.ts';
import { assembleOne, loadVariantsFile, type VariantJob } from './assemble-h01-series.ts';

const HERE = resolve(import.meta.dir);
const REPO = resolve(HERE, '../../../../..');
const FINALS_DIR = resolve(REPO, 'output/h01/finals/h01-series');
const RENDER_SERIES = resolve(REPO, 'packages/render-spike/src/h01/render-h01-series.ts');

const VARIANT_ID = 'H01V03';
const VIDEO_ID = 'H01V03-VOICETEST2-20260903';
const V1_WORK_DIR = join(FINALS_DIR, 'work', 'H01V03-VOICETEST-20260903');
const VOICE_ID = '4v4Aiul4nRXeh3c3syXm';
const VOICE_NAME = 'Course Creator (Stephanie) - H01 V03 test';
const API_BASE = 'https://api.elevenlabs.io/v1';

/** Hook line exactly as produced in the current burn.ass HookBig cues
 *  ("WAIT…" / "WHAT IS THAT?"). Tags are the only addition. */
const HOOK_TEXT_PLAIN = 'Wait… what is that?';
const HOOK_TEXT_V3 = '[gasps] Wait… [excitedly] what is that?';
/** Speech placement: the H3Max original has a small inhale ~0.9s and speech
 *  onset 1.99s; the TTS audio (incl. the initial gasp) is laid in at LEAD_S
 *  so the lipsync animates the mouth at the same screen moments. */
const LEAD_S = 1.7;
const LIPSYNC_QUOTED_USD = 0.014;
const QC_QUOTED_USD = 0.002;

const workDir = join(FINALS_DIR, 'work', VIDEO_ID);
const takeDir = resolve(REPO, 'output/hooks/h01-series', VARIANT_ID, 'take5');
const hookVideoSource = join(takeDir, 'hook_h3max_source.mp4');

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

async function elevenFetch(path: string, init: RequestInit): Promise<Response> {
  const apiKey = required('ELEVENLABS_API_KEY');
  return fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'xi-api-key': apiKey, ...(init.headers ?? {}) },
  });
}

async function characterCount(): Promise<number | null> {
  const r = await elevenFetch('/user/subscription', { method: 'GET' });
  if (!r.ok) return null;
  const j = (await r.json()) as { character_count?: number };
  return j.character_count ?? null;
}

/** Hook TTS with eleven_v3 (same voice as the body). Fallback
 *  eleven_multilingual_v2 with style settings, plain text (v2 would speak
 *  the tags aloud). */
async function ttsHook(): Promise<{ wavPath: string; model: string; text: string }> {
  const metaPath = join(workDir, 'tts_hook_meta.json');
  const wavPath = join(workDir, 'tts_hook.wav');
  if (existsSync(metaPath) && existsSync(wavPath)) {
    const meta = JSON.parse(await readFile(metaPath, 'utf8')) as { model: string; text: string };
    console.log(`[voicetest2] hook TTS reused (${meta.model})`);
    return { wavPath, model: meta.model, text: meta.text };
  }
  const attempts: Array<{ model: string; text: string; voiceSettings?: object }> = [
    { model: 'eleven_v3', text: HOOK_TEXT_V3 },
    {
      model: 'eleven_multilingual_v2',
      text: HOOK_TEXT_PLAIN,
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
      console.warn(`[voicetest2] hook TTS ${lastError} — trying next model`);
      continue;
    }
    await writeFile(join(workDir, 'tts_hook.mp3'), new Uint8Array(await r.arrayBuffer()));
    execFileSync(resolveFfmpegPath(), [
      '-y', '-loglevel', 'error',
      '-i', join(workDir, 'tts_hook.mp3'), '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath,
    ]);
    await writeFile(metaPath, `${JSON.stringify({
      model: attempt.model, text: attempt.text, plainText: HOOK_TEXT_PLAIN,
      voiceId: VOICE_ID, createdAt: new Date().toISOString(),
    }, null, 2)}\n`);
    console.log(`[voicetest2] hook TTS done (${attempt.model}, ${probeSeconds(wavPath).toFixed(2)}s)`);
    return { wavPath, model: attempt.model, text: attempt.text };
  }
  throw new Error(`hook TTS failed on all models. Last: ${lastError}`);
}

/** TTS audio placed at LEAD_S and padded with silence to the hook video
 *  duration — Kling lipsync gets audio matching the video length, and the
 *  mouth animates at the same screen moments as the original performance. */
function padHookAudio(ttsWavPath: string, videoSeconds: number): string {
  const outPath = join(workDir, 'hook_audio_padded.wav');
  if (existsSync(outPath)) {
    console.log('[voicetest2] padded hook audio reused');
    return outPath;
  }
  const ttsSeconds = probeSeconds(ttsWavPath);
  if (ttsSeconds > videoSeconds - LEAD_S + 0.05) {
    throw new Error(
      `hook TTS is ${ttsSeconds.toFixed(2)}s but only ${(videoSeconds - LEAD_S).toFixed(2)}s ` +
        'fits before the video ends — regenerate with shorter delivery instead of truncating words',
    );
  }
  execFileSync(resolveFfmpegPath(), [
    '-y', '-loglevel', 'error',
    '-i', ttsWavPath,
    '-af', `adelay=${Math.round(LEAD_S * 1000)}:all=1,apad`,
    '-t', videoSeconds.toFixed(3),
    '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le',
    outPath,
  ]);
  console.log(`[voicetest2] hook audio padded: lead ${LEAD_S}s, total ${videoSeconds.toFixed(3)}s`);
  return outPath;
}

/** Word timings for the hook line via ElevenLabs forced alignment on the
 *  PADDED audio (timings are then already on the final hook timeline). */
async function alignHook(paddedWavPath: string): Promise<{ characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] }> {
  const alignmentPath = join(workDir, 'hook_alignment.json');
  if (existsSync(alignmentPath)) {
    console.log('[voicetest2] hook forced alignment reused');
    return JSON.parse(await readFile(alignmentPath, 'utf8'));
  }
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(await readFile(paddedWavPath))], { type: 'audio/wav' }), 'hook.wav');
  form.append('text', HOOK_TEXT_PLAIN);
  const r = await elevenFetch('/forced-alignment', { method: 'POST', body: form });
  if (!r.ok) throw new Error(`forced-alignment HTTP ${r.status}: ${(await r.text()).slice(0, 500)}`);
  const j = (await r.json()) as Record<string, unknown>;
  const src = (j.alignment ?? j) as Record<string, unknown>;
  let normalized: { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] };
  if (Array.isArray(src.characters) && typeof src.characters[0] === 'string') {
    normalized = src as never;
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
  return normalized;
}

function hookWordsFromAlignment(a: { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] }): Array<{ text: string; start: number; end: number }> {
  const words: Array<{ text: string; start: number; end: number }> = [];
  let cur: { text: string; start: number; end: number } | null = null;
  for (let i = 0; i < a.characters.length; i++) {
    const ch = a.characters[i]!;
    if (ch === ' ' || ch === '\n') {
      if (cur) { words.push(cur); cur = null; }
      continue;
    }
    if (!cur) cur = { text: '', start: a.character_start_times_seconds[i]!, end: a.character_end_times_seconds[i]! };
    cur.text += ch;
    cur.end = a.character_end_times_seconds[i]!;
  }
  if (cur) words.push(cur);
  return words;
}

async function lipsyncHook(paddedWavPath: string): Promise<{ videoPath: string; requestId: string | null }> {
  const outDir = join(workDir, 'hook-lipsync');
  await mkdir(outDir, { recursive: true });
  const finalPath = join(outDir, 'hook_lipsynced.mp4');
  const reqIdPath = join(outDir, 'fal_request_id.txt');
  if (existsSync(finalPath)) {
    console.log('[voicetest2] lipsync reused');
    return { videoPath: finalPath, requestId: existsSync(reqIdPath) ? (await readFile(reqIdPath, 'utf8')).trim() : null };
  }
  const result = await lipsyncRevoice({
    videoPath: hookVideoSource,
    audioPath: paddedWavPath,
    outDir,
    storagePrefix: 'h01-voicetest2/H01V03-take5',
    resumeRequestId: existsSync(reqIdPath) ? (await readFile(reqIdPath, 'utf8')).trim() : undefined,
    onRequestId: async (id) => { await writeFile(reqIdPath, id); },
  });
  // The historical stage names its output final_matilda.mp4 — rename honest.
  await rename(result.videoPath, finalPath);
  console.log(`[voicetest2] lipsync done → ${finalPath} (${probeSeconds(finalPath).toFixed(3)}s)`);
  return { videoPath: finalPath, requestId: (await readFile(reqIdPath, 'utf8')).trim() };
}

async function main(): Promise<void> {
  await loadEnvChain(REPO);
  await mkdir(workDir, { recursive: true });
  const charsBefore = await characterCount();

  const file = loadVariantsFile();
  const entry = file.variants.find((v) => v.variant === VARIANT_ID);
  if (!entry) throw new Error(`${VARIANT_ID}: not in variants.json`);
  const job: VariantJob = entry;
  const videoSeconds = probeSeconds(hookVideoSource);

  // 1-3. Hook TTS → pad to video length → forced alignment → lipsync.
  const { wavPath: ttsWav, model: hookModel, text: hookText } = await ttsHook();
  const paddedWav = padHookAudio(ttsWav, videoSeconds);
  const hookAlignment = await alignHook(paddedWav);
  const { videoPath: lipsyncedPath, requestId } = await lipsyncHook(paddedWav);
  const hookSeconds = probeSeconds(lipsyncedPath);

  // 4. Transcript QC of the new hook audio (same Gemini gate as the series).
  const hookQcDir = join(workDir, 'hook-qc');
  await mkdir(hookQcDir, { recursive: true });
  const hookQcPath = join(hookQcDir, 'qc.json');
  let hookQc: object;
  if (existsSync(hookQcPath)) {
    hookQc = JSON.parse(await readFile(hookQcPath, 'utf8'));
    console.log('[voicetest2] hook transcript QC reused');
  } else {
    hookQc = await qcVideo({
      videoPath: lipsyncedPath,
      outDir: hookQcDir,
      expectedLine: 'wait, what is that?',
      promptVersion: 'voicetest2-tts-hook',
    });
    await writeFile(hookQcPath, `${JSON.stringify(hookQc, null, 2)}\n`);
  }
  console.log('[voicetest2] hook QC:', JSON.stringify(hookQc));

  // Hook caption timings from the alignment (back-to-back karaoke, last word
  // holds to the cut — same display logic as the fixed V01-era times).
  const hookWordsRaw = hookWordsFromAlignment(hookAlignment);
  const hookWords = hookWordsRaw.map((w) => w.text.toUpperCase());
  const hookTimes: Array<[number, number]> = hookWordsRaw.map((w, i) => [
    i === 0 ? Math.max(0.5, w.start - 0.4) : w.start,
    i + 1 < hookWordsRaw.length ? hookWordsRaw[i + 1]!.start : hookSeconds,
  ]);
  console.log('[voicetest2] hook cues:', JSON.stringify(hookWords.map((w, i) => [w, hookTimes[i]])));

  if (process.env.PREPARE_ONLY === '1') {
    console.log('[voicetest2] PREPARE_ONLY — stopping before assembly/render.');
    return;
  }

  // 5. Assembly: body narration artifacts reused from v1 (body unchanged).
  const bodyWavPath = join(V1_WORK_DIR, 'narration_body.wav');
  const bodyAlignmentPath = join(V1_WORK_DIR, 'alignment_voicetest.json');
  const bodySeconds = probeSeconds(bodyWavPath);
  const assembleManifest = (await assembleOne(job, bodySeconds, {
    videoId: VIDEO_ID,
    masterPath: bodyWavPath,
    alignmentPath: bodyAlignmentPath,
    bodyFromSeconds: 0,
    hookVideoPath: lipsyncedPath,
    hookNarrationVideoPath: lipsyncedPath,
    hookOverride: { words: hookWords, times: hookTimes },
    hookVoiceLabel: `ElevenLabs TTS ${VOICE_NAME} (${VOICE_ID}), model ${hookModel}, hook lipsynced via fal Kling`,
    extraManifest: {
      voicetest2: {
        reason: 'v1 rejected 2026-09-03: STS hook kept H3Max whisper-flat prosody; hook is now TTS eleven_v3 (same voice as body) + Kling lipsync of take5 video',
        hookTtsModel: hookModel,
        hookTtsTextWithTags: hookText,
        hookPlainText: HOOK_TEXT_PLAIN,
        hookLeadSeconds: LEAD_S,
        hookVideoSeconds: hookSeconds,
        lipsync: {
          model: 'fal-ai/kling-video/lipsync/audio-to-video',
          requestId,
          sourceVideo: hookVideoSource,
          quotedCostUsd: LIPSYNC_QUOTED_USD,
        },
        hookTranscriptQc: hookQc,
        bodyReusedFrom: V1_WORK_DIR,
      },
    },
  })) as { audioQc?: Record<string, unknown> };

  const intermediatePath = join(FINALS_DIR, `${VIDEO_ID}.mp4`);
  const intermediateKeep = join(workDir, 'ffmpeg-intermediate.mp4');
  await rename(intermediatePath, intermediateKeep);

  console.log('[voicetest2] Remotion render (S03 captions)…');
  execFileSync('bun', [RENDER_SERIES, VARIANT_ID], {
    stdio: 'inherit',
    env: { ...process.env, H01_VIDEO_ID: VIDEO_ID, H01_HOOK_VIDEO: lipsyncedPath },
  });
  const finalPath = join(FINALS_DIR, `${VIDEO_ID}.mp4`);
  const totalSeconds = probeSeconds(finalPath);
  await unlink(intermediateKeep);

  // 6. QC frames (incl. two extra mid-speech hook frames for lipsync sanity).
  const qcDir = join(FINALS_DIR, 'qc', VIDEO_ID);
  await mkdir(qcDir, { recursive: true });
  const shots: Array<[string, number]> = [
    ['1_hook', 1.0],
    ['1b_hook_speech_a', Math.min(2.6, hookSeconds - 1)],
    ['1c_hook_speech_b', Math.min(3.6, hookSeconds - 0.5)],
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

  // 7. Measurements: hook section vs body section delivery balance.
  const audioQc2 = {
    hookSectionIntegratedLufs: measureIntegratedLufs(finalPath, { ss: 0, to: hookSeconds }),
    bodySectionIntegratedLufs: measureIntegratedLufs(finalPath, { ss: hookSeconds, to: totalSeconds }),
    finalIntegratedLufs: measureIntegratedLufs(finalPath),
    hookNarrationAloneLufs: measureIntegratedLufs(paddedWav),
    note: 'sections measured on the final mp4 (hook 0..hookSeconds vs body hookSeconds..end); bed plays under both, sidechain-ducked',
  };
  console.log('[voicetest2] audio:', JSON.stringify(audioQc2));

  // 8. Merge manifest.
  const charsAfter = await characterCount();
  const creditsUsed = charsBefore !== null && charsAfter !== null ? charsAfter - charsBefore : null;
  const manifestPath = join(FINALS_DIR, `${VIDEO_ID}_manifest.json`);
  const renderManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  const merged = {
    ...renderManifest,
    kind: 'internal_test_render_no_publication',
    voicetest2: {
      defect: 'v1 hook = ElevenLabs STS of the H3Max source → kept whisper-flat prosody, clashed with the energetic eleven_v3 body (Bogdan reject 2026-09-03)',
      fix: 'hook line generated via TTS (same voice/model as body), take5 hook VIDEO lipsynced to it (fal Kling LipSync audio-to-video); hook caption timings from forced alignment of the new hook audio',
      voice: { voiceId: VOICE_ID, name: VOICE_NAME },
      hookTts: { model: hookModel, textWithTags: hookText, plainText: HOOK_TEXT_PLAIN, leadSeconds: LEAD_S, paddedToSeconds: videoSeconds },
      lipsync: { model: 'fal-ai/kling-video/lipsync/audio-to-video', requestId, sourceVideo: hookVideoSource, outputSeconds: hookSeconds, quotedCostUsd: LIPSYNC_QUOTED_USD },
      hookTranscriptQc: hookQc,
      body: { reusedFrom: 'H01V03-VOICETEST-20260903 work dir', model: 'eleven_v3', seconds: bodySeconds },
      v1KeptForComparison: join(FINALS_DIR, 'H01V03-VOICETEST-20260903.mp4'),
    },
    gameplay: {
      ...(renderManifest.gameplay as object),
      sourceFile: entry.gameplayFile,
      sourceSha256: entry.gameplaySha256,
    },
    audio: {
      mixQc: assembleManifest.audioQc ?? null,
      delivery: audioQc2,
    },
    spend: {
      elevenlabsCharactersBefore: charsBefore,
      elevenlabsCharactersAfter: charsAfter,
      elevenlabsCreditsUsed: creditsUsed,
      elevenlabsEstimatedUsd: creditsUsed !== null ? Number((creditsUsed * 0.0003).toFixed(4)) : null,
      falLipsyncQuotedUsd: LIPSYNC_QUOTED_USD,
      transcriptQcQuotedUsd: QC_QUOTED_USD,
      note: 'credits = subscription character_count delta (hook TTS + hook forced alignment); body TTS reused from v1 at $0; lipsync per fal quote; QC per OpenRouter Gemini estimate',
    },
    qcFramesDir: qcDir,
  };
  await writeFile(manifestPath, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(`[voicetest2] DONE ${totalSeconds.toFixed(3)}s → ${finalPath}`);
  console.log(`[voicetest2] manifest → ${manifestPath}`);
  console.log(`[voicetest2] QC frames → ${qcDir}`);
}

main().catch((error) => {
  console.error('[voicetest2] FAIL:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
