/**
 * Regenerate the H01V01 Matilda narration master with a brisker opener so the
 * locked timeline actually fits: 0.00-1.05 silent surprise (inhale/room tone),
 * opener fully inside 1.05-3.00 (<=1.95s). The previous accepted master placed
 * the opener at 0.384-2.84 (2.46s long, 140.9 wpm), so Kling started speech
 * almost immediately and the surprise beat never read.
 *
 * One paid ElevenLabs call (v3, Matilda, frozen settings; no time-stretch —
 * pacing comes from punctuation/tags only). The take is then laid out with a
 * pure silence insert so the opener starts at exactly 1.05s, and padded to
 * 18.0s. Pauses are the only thing edited, per the card contract.
 *
 *   bun apps/api/src/scripts/regenerate-h01v01-narration.ts
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ElevenLabsSpeechProvider } from '../providers/elevenlabs.ts';
import { resolveFfmpegPath, resolveFfprobePath } from '../providers/ffmpeg-bin.ts';

const ROOT = resolve(import.meta.dir, '../../../..');
const TOTAL_SECONDS = 18;
// Where the opener must start in the final master. Default 1.05 (card); the
// accepted v3/pro hook video starts speech at 3.01s, so the re-voice layout
// uses REGEN_OPENER_FROM=3.00855.
const OPENER_LOCKED_FROM = Number(process.env.REGEN_OPENER_FROM ?? 1.05);
const OPENER_MAX_SECONDS = Number(process.env.REGEN_OPENER_MAX ?? 1.95);
const MATILDA_VOICE_ID = 'XrExE9yKIg1WjnnlVkGX';
const VOICE_SETTINGS = {
  stability: 0.5,
  similarityBoost: 0.75,
  style: 0,
  useSpeakerBoost: true,
  speed: 1,
} as const;

const SPOKEN_TEXT =
  'Giiirl! what is that? Ad: we may receive a referral reward. This is Freecash, a rewards platform with available games, surveys, app tests, and offers. Rewards vary, so read each task. Follow to see what our test finds.';
const REQUEST_TEXT = [
  '[inhales softly]',
  '[excited] Giiirl! [curious] what is that?',
  'Ad: we may receive a referral reward.',
  'This is Freecash, a rewards platform with available games, surveys, app tests, and offers.',
  'Rewards vary, so read each task.',
  'Follow to see what our test finds.',
].join('\n');

const PHRASES = [
  { text: 'Giiirl! what is that?', lockedFrom: 1.05, lockedTo: 3.0 },
  { text: 'Ad: we may receive a referral reward.', lockedFrom: 3.2, lockedTo: 6.7 },
  {
    text: 'This is Freecash, a rewards platform with available games, surveys, app tests, and offers.',
    lockedFrom: 6.7,
    lockedTo: 12.4,
  },
  { text: 'Rewards vary, so read each task.', lockedFrom: 12.4, lockedTo: 15.0 },
  { text: 'Follow to see what our test finds.', lockedFrom: 15.0, lockedTo: 18.0 },
] as const;

interface Alignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function loadEnvFile(path: string, override = false): Promise<void> {
  if (!existsSync(path)) return;
  const source = await Bun.file(path).text();
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const [, name, rawValue] = match;
    if (!override && process.env[name!] !== undefined) continue;
    let value = rawValue!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[name!] = value;
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function probeDuration(path: string): number {
  const out = execFileSync(
    resolveFfprobePath(),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
    { encoding: 'utf8' },
  ).trim();
  const seconds = Number(out);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`ffprobe returned invalid duration for ${path}: ${out}`);
  }
  return seconds;
}

/** Drop `[...]` audio-tag characters from the alignment stream (v3 includes
 *  request markup in `characters`; the tags carry the nonverbal audio beats). */
function sanitizeAlignment(alignment: Alignment): Alignment {
  const characters: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let insideTag = false;
  for (let i = 0; i < alignment.characters.length; i++) {
    const ch = alignment.characters[i]!;
    if (ch === '[') {
      insideTag = true;
      continue;
    }
    if (ch === ']' && insideTag) {
      insideTag = false;
      continue;
    }
    if (insideTag) continue;
    characters.push(ch);
    starts.push(alignment.character_start_times_seconds[i]!);
    ends.push(alignment.character_end_times_seconds[i]!);
  }
  return {
    characters,
    character_start_times_seconds: starts,
    character_end_times_seconds: ends,
  };
}

function phraseRange(alignment: Alignment, phrase: string): { from: number; to: number } {
  const joined = alignment.characters.join('');
  const pattern = new RegExp(
    phrase
      .split(/\s+/)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('\\s+'),
  );
  const match = pattern.exec(joined);
  if (!match || match.index === undefined) {
    throw new Error(`Phrase missing from alignment: ${phrase}`);
  }
  const charFrom = match.index;
  const charTo = charFrom + match[0].length - 1;
  const from = alignment.character_start_times_seconds[charFrom];
  const to = alignment.character_end_times_seconds[charTo];
  if (from === undefined || to === undefined || to <= from) {
    throw new Error(`VOICE_TIMING_FAILED: invalid alignment for ${phrase}`);
  }
  return { from, to };
}

async function main(): Promise<void> {
  await loadEnvFile(join(ROOT, '.env.local'));
  await loadEnvFile(join(ROOT, 'apps/api/.env'));
  await loadEnvFile(join(ROOT, 'apps/api/.env.local'), true);

  // REGEN_FROM_RAW=<existing run dir>: reuse its saved raw+alignment (zero new
  // TTS spend) to re-run layout/validation after code fixes.
  const fromRaw = process.env.REGEN_FROM_RAW?.trim();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
  const runId = fromRaw
    ? `${fromRaw
        .replace(/[\\/]$/, '')
        .split(/[\\/]/)
        .pop()!}-relayout`
    : `H01V01-audio-brisk-${timestamp}`;
  const outDir = resolve(ROOT, 'output/h01/runs', runId);
  await mkdir(outDir, { recursive: false });

  const rawPath = join(outDir, 'H01V01_narration_raw.mp3');
  const alignmentPath = join(outDir, 'H01V01_alignment.json');
  if (fromRaw) {
    const srcDir = resolve(ROOT, fromRaw);
    const srcRaw = join(srcDir, 'H01V01_narration_raw.mp3');
    const srcAlignment = join(srcDir, 'H01V01_alignment.json');
    if (!existsSync(srcRaw) || !existsSync(srcAlignment)) {
      throw new Error(`REGEN_FROM_RAW missing artifacts in ${srcDir}`);
    }
    const { copyFile } = await import('node:fs/promises');
    await copyFile(srcRaw, rawPath);
    await copyFile(srcAlignment, alignmentPath);
  } else {
    const speech = new ElevenLabsSpeechProvider({ apiKey: required('ELEVENLABS_API_KEY') });
    const result = await speech.synthesize({
      voiceId: MATILDA_VOICE_ID,
      modelId: 'eleven_v3',
      text: REQUEST_TEXT,
      outputFormat: 'mp3_44100_128',
      settings: VOICE_SETTINGS,
    });
    await writeFile(rawPath, result.bytes);
    await writeFile(alignmentPath, `${JSON.stringify(result.alignment ?? null, null, 2)}\n`);
    if (!result.alignment) throw new Error('ElevenLabs returned no alignment');
  }
  const rawBytes = new Uint8Array(await readFile(rawPath));
  const alignment = sanitizeAlignment(
    JSON.parse(await Bun.file(alignmentPath).text()) as Alignment,
  );
  await writeFile(alignmentPath, `${JSON.stringify(alignment, null, 2)}\n`);

  const ranges = PHRASES.map((phrase) => ({
    text: phrase.text,
    ...phraseRange(alignment, phrase.text),
    lockedFrom: phrase.lockedFrom,
    lockedTo: phrase.lockedTo,
  }));
  const opener = ranges[0]!;
  const openerSeconds = opener.to - opener.from;
  if (openerSeconds > OPENER_MAX_SECONDS) {
    throw new Error(
      `VOICE_TIMING_FAILED: brisk opener still ${openerSeconds.toFixed(2)}s (> ${OPENER_MAX_SECONDS}s window); adjust request text pacing`,
    );
  }
  const rawDuration = probeDuration(rawPath);
  const spokenWords = SPOKEN_TEXT.split(/\s+/).length;
  const wordsPerMinute = (spokenWords / rawDuration) * 60;

  // Lay out: silence insert so the opener starts at exactly 1.05s, pad to 18.0s.
  const shiftSeconds = OPENER_LOCKED_FROM - opener.from;
  const finalPath = join(outDir, 'H01V01_narration.wav');
  const ffmpegArgs = ['-y', '-loglevel', 'error'];
  if (shiftSeconds >= 0) {
    const ms = Math.round(shiftSeconds * 1000);
    ffmpegArgs.push('-i', rawPath, '-af', `adelay=${ms}|${ms},apad,atrim=0:${TOTAL_SECONDS}`);
  } else {
    ffmpegArgs.push(
      '-ss',
      (-shiftSeconds).toFixed(3),
      '-i',
      rawPath,
      '-af',
      `apad,atrim=0:${TOTAL_SECONDS}`,
    );
  }
  ffmpegArgs.push('-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', finalPath);
  execFileSync(resolveFfmpegPath(), ffmpegArgs);
  const finalBytes = new Uint8Array(await readFile(finalPath));
  const finalDuration = probeDuration(finalPath);
  if (Math.abs(finalDuration - TOTAL_SECONDS) > 0.001) {
    throw new Error(`Master duration must be ${TOTAL_SECONDS}s, got ${finalDuration}`);
  }

  const manifest = {
    runId,
    createdAt: new Date().toISOString(),
    mode: 'narration-only',
    purpose:
      'brisk opener so 0.00-1.05 silent surprise reads and opener fits 1.05-3.00; replaces the 0.384s-start master for the new-presenter hook',
    source: { cardId: 'H01V01', specRevision: 3 },
    locked: {
      fullTranscript:
        'Giiirl… what is that? Ad: we may receive a referral reward. This is Freecash, a rewards platform with available games, surveys, app tests, and offers. Rewards vary, so read each task. Follow to see what our test finds.',
      introDurationSeconds: 3,
      totalDurationSeconds: TOTAL_SECONDS,
    },
    narration: {
      provider: 'elevenlabs',
      voiceId: MATILDA_VOICE_ID,
      model: 'eleven_v3',
      voiceSettings: VOICE_SETTINGS,
      generationCount: 1,
      requestText: REQUEST_TEXT,
      spokenText: SPOKEN_TEXT,
      characterCost: String(SPOKEN_TEXT.length),
      outputFormat: 'mp3_44100_128',
      rawPath,
      rawSha256: sha256(rawBytes),
      rawDurationSeconds: rawDuration,
      finalWavPath: finalPath,
      finalWavSha256: sha256(finalBytes),
      finalWavDurationSeconds: finalDuration,
      postProcessing: `silence insert ${shiftSeconds.toFixed(3)}s before the take + pad to 18.0s; no time-stretch, no word edits`,
      wordsPerMinute,
      openerSeconds,
      shiftSeconds,
      phraseRanges: ranges.map((range) => ({
        text: range.text,
        sourceFrom: range.from + shiftSeconds,
        sourceTo: range.to + shiftSeconds,
        lockedFrom: range.lockedFrom,
        lockedTo: range.lockedTo,
        startDriftSeconds: range.from + shiftSeconds - range.lockedFrom,
      })),
      alignmentPath,
    },
  };
  const manifestPath = join(outDir, 'H01V01_narration_manifest.json');
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(
    JSON.stringify(
      {
        runId,
        openerSeconds: Number(openerSeconds.toFixed(3)),
        wordsPerMinute: Number(wordsPerMinute.toFixed(1)),
        shiftSeconds: Number(shiftSeconds.toFixed(3)),
        phraseRanges: manifest.narration.phraseRanges,
        finalPath,
        manifestPath,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
