/** Stage 4: re-voice via ElevenLabs Speech-to-Speech (voice changer).
 *  Converts the timbre of the Kling native track to the variant's voice while
 *  preserving the original timing/prosody — the mouth was animated to this
 *  exact performance, so sync survives with NO lipsync pass, NO onset
 *  measurement, NO per-line fitting. Works for any line, any variant.
 *  Voice is a plain voice_id parameter; Matilda is only the default. */
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveFfmpegPath } from '../../../providers/ffmpeg-bin.ts';
import { required, sha256 } from '../util.ts';

const API_BASE = 'https://api.elevenlabs.io/v1';
const STS_MODEL = 'eleven_multilingual_sts_v2';
const STS_VOICE_SETTINGS = {
  stability: 0.5,
  similarity_boost: 0.75,
  style: 0,
  use_speaker_boost: true,
} as const;

export type StsVoiceSettings = typeof STS_VOICE_SETTINGS;

/** Matilda — the default voice only; override per variant via batch `voice`. */
export const DEFAULT_VOICE_ID = 'XrExE9yKIg1WjnnlVkGX';
export const QUOTED_REVOLICE_COST_USD = 0.01;

export interface RevoiceResult {
  finalPath: string;
  finalSha256: string;
}

function runFfmpeg(args: string[]): void {
  const r = spawnSync(resolveFfmpegPath(), args, { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`ffmpeg failed: ${r.stderr.slice(0, 500)}`);
  }
}

export async function stsRevoice(opts: {
  videoPath: string;
  voiceId?: string;
  outDir: string;
  /** Override ElevenLabs voice_settings (e.g. style>0 for more expression
   *  on flat sources like H3 native voice, 2026-08-31). */
  voiceSettings?: StsVoiceSettings;
}): Promise<RevoiceResult> {
  const apiKey = required('ELEVENLABS_API_KEY');
  const voiceId = opts.voiceId ?? DEFAULT_VOICE_ID;
  const voiceSettings = opts.voiceSettings ?? STS_VOICE_SETTINGS;
  const outDir = resolve(opts.outDir);

  const sourceAudioPath = join(outDir, 'source_audio.wav');
  runFfmpeg([
    '-y', '-loglevel', 'error',
    '-i', opts.videoPath,
    '-vn', '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le',
    sourceAudioPath,
  ]);
  const sourceAudioBytes = new Uint8Array(await readFile(sourceAudioPath));

  const form = new FormData();
  form.append('audio', new Blob([sourceAudioBytes], { type: 'audio/wav' }), 'source_audio.wav');
  form.append('model_id', STS_MODEL);
  form.append('voice_settings', JSON.stringify(voiceSettings));
  const response = await fetch(
    `${API_BASE}/speech-to-speech/${voiceId}?output_format=mp3_44100_128`,
    { method: 'POST', headers: { 'xi-api-key': apiKey }, body: form },
  );
  if (!response.ok) {
    throw new Error(`STS HTTP ${response.status}: ${(await response.text()).slice(0, 1_000)}`);
  }
  const convertedPath = join(outDir, 'revoice_sts.mp3');
  await writeFile(convertedPath, new Uint8Array(await response.arrayBuffer()));

  // Video stream copied untouched (720p stays exactly what Kling standard
  // produced); only the audio track is replaced.
  const finalPath = join(outDir, 'final.mp4');
  runFfmpeg([
    '-y', '-loglevel', 'error',
    '-i', opts.videoPath,
    '-i', convertedPath,
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-shortest', finalPath,
  ]);
  const finalBytes = new Uint8Array(await readFile(finalPath));
  return { finalPath, finalSha256: sha256(finalBytes) };
}
