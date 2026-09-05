/** Draft voiceover → final narration track (work/narration.wav, 48k mono pcm).
 *  With a voiceId: ElevenLabs speech-to-speech converts the timbre while
 *  preserving the draft's timing/prosody. Constants copied from
 *  hook-conveyor/stages/revoice.ts (2026-08-31) — the video-muxing variant
 *  stays there. With voiceId null: plain format conversion (free dry runs). */
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveFfmpegPath } from '../../providers/ffmpeg-bin.ts';
import { required } from '../hook-conveyor/util.ts';

const API_BASE = 'https://api.elevenlabs.io/v1';
const STS_MODEL = 'eleven_multilingual_sts_v2';
const STS_VOICE_SETTINGS = {
  stability: 0.5,
  similarity_boost: 0.75,
  style: 0,
  use_speaker_boost: true,
} as const;

function toNarrationWav(srcPath: string, workDir: string): string {
  const narrationPath = join(workDir, 'narration.wav');
  const r = spawnSync(
    resolveFfmpegPath(),
    [
      '-y',
      '-loglevel',
      'error',
      '-i',
      srcPath,
      '-ar',
      '48000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      narrationPath,
    ],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${(r.stderr ?? '').slice(-500)}`);
  return narrationPath;
}

/** voiceId null path: draft VO → narration.wav, no API call. */
export function draftToNarration(opts: { draftPath: string; workDir: string }): string {
  return toNarrationWav(opts.draftPath, opts.workDir);
}

/** STS path: draft VO → vo_revoiced.mp3 → narration.wav. ~$0.01 per call. */
export async function stsRevoiceToNarration(opts: {
  draftPath: string;
  voiceId: string;
  workDir: string;
}): Promise<string> {
  const apiKey = required('ELEVENLABS_API_KEY');
  const form = new FormData();
  form.append(
    'audio',
    new Blob([new Uint8Array(await readFile(opts.draftPath))], { type: 'audio/wav' }),
    'draft.wav',
  );
  form.append('model_id', STS_MODEL);
  form.append('voice_settings', JSON.stringify(STS_VOICE_SETTINGS));
  const r = await fetch(
    `${API_BASE}/speech-to-speech/${opts.voiceId}?output_format=mp3_44100_128`,
    {
      method: 'POST',
      headers: { 'xi-api-key': apiKey },
      body: form,
    },
  );
  if (!r.ok) throw new Error(`STS HTTP ${r.status}: ${(await r.text()).slice(0, 1_000)}`);
  const mp3Path = join(opts.workDir, 'vo_revoiced.mp3');
  await writeFile(mp3Path, new Uint8Array(await r.arrayBuffer()));
  return toNarrationWav(mp3Path, opts.workDir);
}
