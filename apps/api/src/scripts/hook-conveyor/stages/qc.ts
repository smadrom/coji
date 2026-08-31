/** Stage 3.5: automated QC of a generated take (user decision 2026-08-31).
 *  Generative timing/text is a lottery — so the conveyor verifies instead of
 *  trusting. Two cheap checks on the Kling native track:
 *
 *  1. TIMING: speech onset (silencedetect) must be >= MIN_SPEECH_ONSET_SEC.
 *     The line lives in shot 2 (starts at ~2s); earlier speech = defect
 *     ("she says it BEFORE the turn" — take1 of H02V02).
 *  2. TEXT: the track is transcribed (Gemini via OpenRouter, ~$0.001) and
 *     must equal the expected line after normalization. Catches Kling's
 *     spelling drift ("G girl, what is that?", "But are you seeing this?").
 *
 *  A failed take is a defect: the orchestrator archives it under take<N>/
 *  and re-rolls the video stage, bounded by MAX attempts and --max-spend. */
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveFfmpegPath } from '../../../providers/ffmpeg-bin.ts';
import { required } from '../util.ts';

/** Shot 1 is 2s; allow a small margin for early ambience vs real speech. */
export const MIN_SPEECH_ONSET_SEC = 1.7;
export const QC_COST_USD = 0.002;
const TRANSCRIBE_MODEL = 'google/gemini-2.5-flash';

export interface QcVerdict {
  ok: boolean;
  promptVersion?: string;
  speechOnsetSec: number | null;
  transcript: string;
  expectedLine: string;
  /** Human-readable defect list; empty when ok. */
  reasons: string[];
  costUsd: number;
}

/** First non-silent moment per silencedetect stderr; null = fully silent. */
export function parseSpeechOnsetSec(silencedetectStderr: string): number | null {
  const m = silencedetectStderr.match(/silence_end:\s*([\d.]+)/);
  return m ? Number(m[1]) : null;
}

/** Spelling-drift tolerant comparison: lowercase, punctuation stripped,
 *  3+ repeated letters collapsed ("giiirl" -> "girl"), whitespace folded. */
export function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .replace(/(.)\1{2,}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function lineMatches(transcript: string, expectedLine: string): boolean {
  return normalizeSpeech(transcript) === normalizeSpeech(expectedLine);
}

function speechOnsetSec(audioPath: string): number | null {
  const r = spawnSync(
    resolveFfmpegPath(),
    ['-hide_banner', '-i', audioPath, '-af', 'silencedetect=noise=-35dB:d=0.25', '-f', 'null', '-'],
    { encoding: 'utf8' },
  );
  // silencedetect reports on stderr; a zero exit with no markers = no silence.
  return parseSpeechOnsetSec(r.stderr ?? '');
}

async function transcribeAudio(audioPath: string): Promise<string> {
  const apiKey = required('OPENROUTER_API_KEY');
  const audioBytes = new Uint8Array(await readFile(audioPath));
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': process.env.OPENROUTER_SITE_URL?.trim() || 'http://localhost:5173',
      'X-Title': process.env.OPENROUTER_APP_NAME?.trim() || 'coji',
    },
    body: JSON.stringify({
      model: TRANSCRIBE_MODEL,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Transcribe verbatim every word spoken in this audio. Reply with ONLY the transcript, nothing else. If there is no speech, reply NO_SPEECH.',
            },
            {
              type: 'input_audio',
              input_audio: {
                data: Buffer.from(audioBytes).toString('base64'),
                format: 'wav',
              },
            },
          ],
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`transcribe HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
  }
  const json = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
  const content = json.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('transcribe returned empty content');
  }
  return content.trim();
}

/** Extracts the track, runs both checks. Throws only on infrastructure
 *  errors (ffmpeg/transcribe down) — a DEFECT is a verdict, not an error. */
export async function qcVideo(opts: {
  videoPath: string;
  outDir: string;
  expectedLine: string;
  promptVersion?: string;
}): Promise<QcVerdict> {
  const outDir = resolve(opts.outDir);
  // Same name the revoice stage uses: it re-extracts later, no duplicate file.
  const audioPath = join(outDir, 'source_audio.wav');
  const extract = spawnSync(
    resolveFfmpegPath(),
    ['-y', '-loglevel', 'error', '-i', opts.videoPath, '-vn', '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', audioPath],
    { encoding: 'utf8' },
  );
  if (extract.status !== 0) {
    throw new Error(`ffmpeg audio extract failed: ${(extract.stderr ?? '').slice(0, 500)}`);
  }

  const onset = speechOnsetSec(audioPath);
  const transcript = onset === null ? '' : await transcribeAudio(audioPath);

  const reasons: string[] = [];
  if (onset === null) {
    reasons.push('no speech detected at all');
  } else if (onset < MIN_SPEECH_ONSET_SEC) {
    reasons.push(`speech starts at ${onset.toFixed(2)}s, before the turn (< ${MIN_SPEECH_ONSET_SEC}s)`);
  }
  if (onset !== null && !lineMatches(transcript, opts.expectedLine)) {
    reasons.push(`transcript "${transcript}" != expected "${opts.expectedLine}"`);
  }

  return {
    ok: reasons.length === 0,
    ...(opts.promptVersion ? { promptVersion: opts.promptVersion } : {}),
    speechOnsetSec: onset,
    transcript,
    expectedLine: opts.expectedLine,
    reasons,
    costUsd: onset === null ? 0 : QC_COST_USD,
  };
}
