/** Stage 4a: build the Matilda re-voice track for a variant's line.
 *  Measure the video's speech onset (silencedetect), TTS the line with the
 *  locked Matilda voice, then adelay to the onset + trim to the video length.
 *  Silence insert only — never time-stretch (2026-08-27 lessons). */
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ElevenLabsSpeechProvider } from '../../../providers/elevenlabs.ts';
import { resolveFfmpegPath, resolveFfprobePath } from '../../../providers/ffmpeg-bin.ts';
import { required, sha256 } from '../util.ts';

export const MATILDA_VOICE_ID = 'XrExE9yKIg1WjnnlVkGX';
export const VOICE_SETTINGS = {
  stability: 0.5,
  similarityBoost: 0.75,
  style: 0,
  useSpeakerBoost: true,
  speed: 1,
} as const;

export interface RevoiceAudio {
  audioPath: string;
  audioSha256: string;
  speechOnsetSeconds: number;
  rawDurationSeconds: number;
}

function probeDuration(path: string): number {
  const out = spawnSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  );
  const seconds = Number(out.stdout.trim());
  if (out.status !== 0 || !Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`ffprobe returned invalid duration for ${path}: ${out.stdout} ${out.stderr}`);
  }
  return seconds;
}

/** The first silence_end marks the end of the leading silence = speech onset. */
export function parseSpeechOnset(stderr: string): number {
  const match = /silence_end:\s*([\d.]+)/.exec(stderr);
  if (!match) {
    throw new Error('SPEECH_ONSET_FAILED: no silence_end in silencedetect output');
  }
  return Number(match[1]);
}

export function assertLineFits(
  rawSeconds: number,
  onsetSeconds: number,
  videoSeconds: number,
): void {
  const tail = videoSeconds - onsetSeconds;
  if (rawSeconds > tail) {
    throw new Error(
      `VOICE_TIMING_FAILED: take is ${rawSeconds.toFixed(2)}s but only ${tail.toFixed(2)}s remains after the ${onsetSeconds.toFixed(2)}s onset; shorten the line`,
    );
  }
}

function detectSpeechOnset(videoPath: string): number {
  const out = spawnSync(
    resolveFfmpegPath(),
    ['-i', videoPath, '-af', 'silencedetect=noise=-35dB:d=0.25', '-f', 'null', '-'],
    { encoding: 'utf8' },
  );
  return parseSpeechOnset(out.stderr);
}

export async function buildRevoiceAudio(opts: {
  line: string;
  videoPath: string;
  outDir: string;
}): Promise<RevoiceAudio> {
  const videoSeconds = probeDuration(opts.videoPath);
  const onset = detectSpeechOnset(opts.videoPath);

  const speech = new ElevenLabsSpeechProvider({ apiKey: required('ELEVENLABS_API_KEY') });
  const result = await speech.synthesize({
    voiceId: MATILDA_VOICE_ID,
    modelId: 'eleven_v3',
    text: opts.line,
    outputFormat: 'mp3_44100_128',
    settings: VOICE_SETTINGS,
  });
  const outDir = resolve(opts.outDir);
  const rawPath = join(outDir, 'revoice_raw.mp3');
  await writeFile(rawPath, result.bytes);
  const rawSeconds = probeDuration(rawPath);
  assertLineFits(rawSeconds, onset, videoSeconds);

  const ms = Math.round(onset * 1000);
  const audioPath = join(outDir, 'revoice.wav');
  const laid = spawnSync(resolveFfmpegPath(), [
    '-y',
    '-loglevel',
    'error',
    '-i',
    rawPath,
    '-af',
    `adelay=${ms}|${ms},apad,atrim=0:${videoSeconds}`,
    '-ar',
    '48000',
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    audioPath,
  ]);
  if (laid.status !== 0) throw new Error(`ffmpeg layout failed: ${laid.stderr}`);
  const finalSeconds = probeDuration(audioPath);
  if (Math.abs(finalSeconds - videoSeconds) > 0.05) {
    throw new Error(
      `revoice.wav must match the video length ${videoSeconds}s, got ${finalSeconds}`,
    );
  }
  const audioBytes = new Uint8Array(await Bun.file(audioPath).arrayBuffer());
  return {
    audioPath,
    audioSha256: sha256(audioBytes),
    speechOnsetSeconds: onset,
    rawDurationSeconds: rawSeconds,
  };
}
