/**
 * Subtitle utilities for the GCO ad-mode — shared by the ffmpeg export AND
 * the editor preview so both chunk and time identically.
 *
 * No word-level timestamps exist (HeyGen/Kling return only the clip
 * duration), so a clip's VO line is split into ~3–4-word chunks whose timing
 * is PROPORTIONAL to word count (the documented "even speech" assumption).
 *
 * LEAF module: zero Node-only imports — the web bundle imports this directly
 * (same discipline as ../video.ts).
 */

export interface SubtitleSegment {
  /** Window start, seconds (composition timeline). */
  from: number;
  /** Window end, seconds. */
  to: number;
  text: string;
}

export const SUBTITLE_CHUNK_MAX_WORDS = 4;

/**
 * Split one segment's text into ≤maxWords chunks, timed proportionally to each
 * chunk's word count. Chunks cover [from, to] exactly (no gaps, no overlap);
 * the word remainder is distributed from the front (10 words → 4/3/3).
 */
export function chunkSubtitleText(
  text: string,
  from: number,
  to: number,
  maxWords: number = SUBTITLE_CHUNK_MAX_WORDS,
): SubtitleSegment[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || to <= from) return [];
  const chunkCount = Math.ceil(words.length / maxWords);
  const base = Math.floor(words.length / chunkCount);
  const extra = words.length % chunkCount;
  const chunks: string[][] = [];
  let i = 0;
  for (let c = 0; c < chunkCount; c++) {
    const size = base + (c < extra ? 1 : 0);
    chunks.push(words.slice(i, i + size));
    i += size;
  }
  const span = to - from;
  let cursor = from;
  return chunks.map((chunk) => {
    const dur = (span * chunk.length) / words.length;
    const seg = { from: cursor, to: cursor + dur, text: chunk.join(' ') };
    cursor += dur;
    return seg;
  });
}

/** Chunk every segment (per-clip VO lines → display-sized subtitle cues). */
export function chunkSubtitles(
  segments: SubtitleSegment[],
  maxWords: number = SUBTITLE_CHUNK_MAX_WORDS,
): SubtitleSegment[] {
  return segments.flatMap((s) => chunkSubtitleText(s.text, s.from, s.to, maxWords));
}

/** The cue active at `seconds` (from ≤ t < to; the last cue includes its end). */
export function subtitleAtSeconds(
  segments: SubtitleSegment[],
  seconds: number,
): SubtitleSegment | null {
  for (const s of segments) {
    if (seconds >= s.from && seconds < s.to) return s;
  }
  const last = segments[segments.length - 1];
  return last && seconds === last.to ? last : null;
}

// --- ASS (Advanced SubStation Alpha) generation -----------------------------

/** ASS event timestamp: H:MM:SS.cc (centiseconds). */
export function assTimestamp(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

/** Escape ASS override-block chars + newlines in cue text. */
function assEscape(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N');
}

export interface AssOptions {
  playResX?: number;
  playResY?: number;
  fontName?: string;
  fontSize?: number;
  /** Bottom margin (px) — keeps cues above the scrolling disclaimer ticker. */
  marginV?: number;
}

/**
 * A complete .ass document for the given cues: bottom-centred (Alignment=2),
 * bold Roboto with a 3px outline. Burnt via ffmpeg's `subtitles` filter
 * (libass resolves the font through fontconfig, substituting a system sans
 * when Roboto is not installed).
 */
export function buildAssDocument(segments: SubtitleSegment[], opts: AssOptions = {}): string {
  const x = opts.playResX ?? 1080;
  const y = opts.playResY ?? 1920;
  const font = opts.fontName ?? 'Roboto';
  const size = opts.fontSize ?? 64;
  const marginV = opts.marginV ?? 240;
  const events = segments
    .map(
      (s) =>
        `Dialogue: 0,${assTimestamp(s.from)},${assTimestamp(s.to)},Default,,0,0,0,,${assEscape(s.text)}`,
    )
    .join('\n');
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${x}`,
    `PlayResY: ${y}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${font},${size},&H00FFFFFF,&H000019FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,2,60,60,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    events,
    '',
  ].join('\n');
}
