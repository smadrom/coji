/**
 * Full from-zero ad chain, ONE command: hook-conveyor (new START/END frames →
 * hook video → STS revoice) → draft VO assembly (hook audio + TTS body,
 * idempotent) → manifest → T1 template assembly.
 *
 * Creative input lives ONLY in the chain JSON (prompts/hypotheses); every
 * stage is automatic and idempotent — existing artifacts are reused ($0
 * re-runs), a failed stage resumes on rerun.
 *
 * Run: bun apps/api/src/scripts/ad-templates/run-t1-chain.ts <chain.json>
 *
 * Chain JSON:
 * {
 *   "videoId": "T1-ZERO-...",
 *   "template": "t1",
 *   "hook": { "batch": "hooks-batch-x.json", "videoModel": "h3max", "maxSpendUsd": 1.2 },
 *   "voiceId": "<elevenlabs id>",          // STS + TTS voice (one identity per video)
 *   "ttsBody": "[excited] Body text with eleven_v3 tags...",
 *   "transcript": "hook line\nPlain body text (NO tags — forced alignment input)",
 *   "gameplay": "G:/path/gameplay.mp4",   // SUPPLIED asset (never generated or cut)
 *   "gameplayStartSec": 12,
 *   "endcard": "G:/path/endcard.mp4",        // SUPPLIED asset (never generated or cut)
 *   "captionPreset": "S01"                  // optional
 * }
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveFfmpegPath } from '../../providers/ffmpeg-bin.ts';
import { parseBatch } from '../hook-conveyor/batch.ts';
import { loadEnvChain, required } from '../hook-conveyor/util.ts';

const REPO = resolve(import.meta.dir, '../../../../..');
const RUN_HOOK_BATCH = join(
  REPO,
  'apps',
  'api',
  'src',
  'scripts',
  'hook-conveyor',
  'run-hook-batch.ts',
);
const ASSEMBLE_TEMPLATE = join(
  REPO,
  'apps',
  'api',
  'src',
  'scripts',
  'ad-templates',
  'assemble-template.ts',
);

const TTS_MODEL = 'eleven_v3';
const TTS_VOICE_SETTINGS = {
  stability: 0.45,
  similarity_boost: 0.75,
  style: 0.4,
  use_speaker_boost: true,
} as const;

interface ChainConfig {
  videoId: string;
  template: string;
  hook: { batch: string; videoModel: 'kling' | 'h3max'; maxSpendUsd: number };
  voiceId: string;
  ttsBody: string;
  transcript: string;
  gameplay: string;
  gameplayStartSec: number;
  endcard: string;
  captionPreset?: string;
}

function run(bin: string, args: string[]): void {
  const r = spawnSync(bin, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${bin} failed: ${(r.stderr ?? '').slice(-400)}`);
}

/** 48k mono pcm conversion (idempotency is the caller's existsSync check). */
function toWav(src: string, out: string): void {
  run(resolveFfmpegPath(), [
    '-y',
    '-loglevel',
    'error',
    '-i',
    src,
    '-vn',
    '-ar',
    '48000',
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    out,
  ]);
}

async function ttsBody(text: string, voiceId: string, outPath: string): Promise<void> {
  const r = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`,
    {
      method: 'POST',
      headers: { 'xi-api-key': required('ELEVENLABS_API_KEY'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: TTS_MODEL, voice_settings: TTS_VOICE_SETTINGS }),
    },
  );
  if (!r.ok) throw new Error(`TTS HTTP ${r.status}: ${(await r.text()).slice(0, 400)}`);
  await writeFile(outPath, new Uint8Array(await r.arrayBuffer()));
  console.log(`[chain] TTS body saved (${text.length} chars)`);
}

async function main(): Promise<void> {
  const chainPath = resolve(
    process.argv[2] ??
      (() => {
        throw new Error('usage: run-t1-chain.ts <chain.json>');
      })(),
  );
  const chain = JSON.parse(await readFile(chainPath, 'utf8')) as ChainConfig;
  await loadEnvChain(REPO);

  const outDir = join(REPO, 'output', 'templates', chain.videoId);
  const assetsDir = join(outDir, 'assets');
  const workDir = join(outDir, 'work');
  await mkdir(assetsDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  // 1. Hook: START/END frames → video → QC → STS revoice (idempotent inside).
  const batchPath = resolve(chain.hook.batch);
  const [variant] = parseBatch(JSON.parse(await readFile(batchPath, 'utf8')));
  if (!variant) throw new Error(`empty hook batch: ${batchPath}`);
  const hookStatePath = join(REPO, 'output', 'hooks', variant.id, 'state.json');
  execFileSync(
    'bun',
    [
      RUN_HOOK_BATCH,
      '--batch',
      batchPath,
      '--video-model',
      chain.hook.videoModel,
      '--max-spend',
      String(chain.hook.maxSpendUsd),
    ],
    { stdio: 'inherit' },
  );
  const hookState = JSON.parse(await readFile(hookStatePath, 'utf8')) as {
    stage: string;
    artifacts?: { final?: string };
  };
  if (hookState.stage !== 'done' || !hookState.artifacts?.final) {
    throw new Error(
      `hook ${variant.id} not done (stage=${hookState.stage}) — fix and rerun this chain`,
    );
  }
  const hookFinal = hookState.artifacts.final;
  console.log(`[chain] hook: ${hookFinal}`);

  // 2. Draft VO = hook audio (already the target voice → lipsync preserved)
  //    + TTS body. Concatenated VO is timed to the hook BY CONSTRUCTION.
  const draftVoPath = join(workDir, 'draft_vo.wav');
  if (existsSync(draftVoPath)) {
    console.log('[chain] draft VO reused');
  } else {
    const ttsMp3 = join(assetsDir, 'tts_body.mp3');
    if (!existsSync(ttsMp3)) await ttsBody(chain.ttsBody, chain.voiceId, ttsMp3);
    const hookAudio = join(workDir, 'hook_audio.wav');
    const bodyWav = join(workDir, 'tts_body.wav');
    toWav(hookFinal, hookAudio);
    toWav(ttsMp3, bodyWav);
    run(resolveFfmpegPath(), [
      '-y',
      '-loglevel',
      'error',
      '-i',
      hookAudio,
      '-i',
      bodyWav,
      '-filter_complex',
      '[0:a][1:a]concat=n=2:v=0:a=1[out]',
      '-map',
      '[out]',
      '-ar',
      '48000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      draftVoPath,
    ]);
    console.log(`[chain] draft VO assembled (hook audio + TTS body) → ${draftVoPath}`);
  }

  // 3. Endcard is a SUPPLIED asset — the chain never generates or cuts it.
  if (!existsSync(chain.endcard)) throw new Error(`supplied endcard missing: ${chain.endcard}`);
  const endcardPath = resolve(chain.endcard);

  // 4. Manifest (voiceId null: the draft VO is already the target voice —
  //    STS would be a paid no-op here).
  const manifestPath = join(outDir, 'manifest.json');
  await writeFile(
    manifestPath,
    `${JSON.stringify(
      {
        videoId: chain.videoId,
        template: chain.template,
        slots: {
          genClip: hookFinal,
          gameplay: chain.gameplay,
          gameplayStartSec: chain.gameplayStartSec,
          endcard: endcardPath,
          draftVoiceover: draftVoPath,
          voiceId: null,
          ...(chain.captionPreset ? { captionPreset: chain.captionPreset } : {}),
        },
        transcript: chain.transcript,
      },
      null,
      2,
    )}\n`,
  );

  // 5. T1 assembly (probe → premix → align → smoke → full; idempotent stages).
  execFileSync('bun', [ASSEMBLE_TEMPLATE, manifestPath, '--full'], { stdio: 'inherit' });
  console.log(`[chain] DONE → ${join(outDir, `${chain.videoId}.mp4`)}`);
}

main().catch((err) => {
  console.error('[chain] FAIL:', err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
