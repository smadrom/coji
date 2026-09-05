/** Paged karaoke captions for the template pipeline: forced-alignment words →
 *  CaptionCue[] directly (no ASS round-trip). Paging rules ported verbatim from
 *  buildAss in apps/api/src/scripts/h01-series/assemble-h01-series.ts
 *  (v13/v14, approved by Bogdan 2026-09-01) — do not tune without a verdict. */
import type { CaptionCue, CaptionSpan } from '../h01/H01Captions.tsx';

export interface AlignWord {
  text: string;
  start: number;
  end: number;
}

/** Normalized ElevenLabs forced-alignment shape (parallel arrays). */
export interface CharAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

/** Words (text + start/end seconds) from character-level alignment.
 *  Verbatim copy of wordsFromAlignment() in assemble-h01-series.ts. */
export function wordsFromAlignment(a: CharAlignment): AlignWord[] {
  const words: AlignWord[] = [];
  let cur: AlignWord | null = null;
  for (let i = 0; i < a.characters.length; i++) {
    const ch = a.characters[i]!;
    if (ch === ' ' || ch === '\n') {
      if (cur) {
        words.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur)
      cur = {
        text: '',
        start: a.character_start_times_seconds[i]!,
        end: a.character_end_times_seconds[i]!,
      };
    cur.text += ch;
    cur.end = a.character_end_times_seconds[i]!;
  }
  if (cur) words.push(cur);
  return words;
}

/** Rough width estimate for Arial Black italic caps, in px (from buildAss). */
function estWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) {
    em += ch === ' ' ? 0.3 : /[MW]/.test(ch) ? 0.95 : /[IJ.,:'!?]/.test(ch) ? 0.38 : 0.66;
  }
  return em * size;
}

const GAP_SPLIT_S = 0.3;
const PAGE_MIN_WORDS = 3;
const PAGE_TARGET = 6;
const PAGE_MAX_CHARS = 32;
const PAGE_MAX_SPAN_S = 3.0;
const LINE_MAX_PX = 950;
const BODY_SIZE = 100;
const END_PAD_S = 0.2;

export function buildCaptionCues(bodyWords: AlignWord[]): CaptionCue[] {
  if (bodyWords.length === 0) return [];
  const charCount = (ws: AlignWord[]): number =>
    ws.map((w) => w.text.length).reduce((a, b) => a + b, 0) + ws.length - 1;
  const span = (ws: AlignWord[]): number => ws[ws.length - 1]!.end - ws[0]!.start;

  // 1. Phrase split: punctuation (. , ? !) ends a phrase; a >=0.3s alignment
  //    gap before the next word also ends it.
  const phrases: AlignWord[][] = [];
  let phrase: AlignWord[] = [];
  for (let i = 0; i < bodyWords.length; i++) {
    const w = bodyWords[i]!;
    phrase.push(w);
    const next = bodyWords[i + 1];
    const gap = next ? next.start - w.end : 0;
    if (/[.,?!]$/.test(w.text) || gap >= GAP_SPLIT_S) {
      phrases.push(phrase);
      phrase = [];
    }
  }
  if (phrase.length) phrases.push(phrase);

  // 2. Merge too-short phrases forward when the merged page stays in limits.
  const merged: AlignWord[][] = [];
  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i]!;
    const next = phrases[i + 1];
    if (
      p.length < PAGE_MIN_WORDS &&
      next &&
      [...p, ...next].length <= PAGE_TARGET &&
      charCount([...p, ...next]) <= PAGE_MAX_CHARS &&
      span([...p, ...next]) <= PAGE_MAX_SPAN_S
    ) {
      phrases[i + 1] = [...p, ...next];
    } else {
      merged.push(p);
    }
  }

  // 3. Split long phrases into pages (greedy <=PAGE_TARGET words and
  //    <=PAGE_MAX_CHARS), then rebalance a too-short trailing page.
  const pages: AlignWord[][] = [];
  for (const p of merged) {
    const rest = [...p];
    while (rest.length > 0) {
      const page: AlignWord[] = [];
      while (
        rest.length > 0 &&
        page.length < PAGE_TARGET &&
        charCount([...page, rest[0]!]) <= PAGE_MAX_CHARS
      ) {
        page.push(rest.shift()!);
      }
      if (page.length === 0) page.push(rest.shift()!); // a single overlong word still shows
      while (rest.length > 0 && rest.length < PAGE_MIN_WORDS && page.length > PAGE_MIN_WORDS) {
        rest.unshift(page.pop()!);
      }
      pages.push(page);
    }
  }

  // 4. Pages spanning > PAGE_MAX_SPAN_S are halved by word count.
  const finalPages: AlignWord[][] = [];
  for (const p of pages) {
    if (span(p) > PAGE_MAX_SPAN_S && p.length > PAGE_MIN_WORDS) {
      const mid = Math.ceil(p.length / 2);
      finalPages.push(p.slice(0, mid), p.slice(mid));
    } else {
      finalPages.push(p);
    }
  }

  // 5. Wrap each page into <=2 lines by width (word indices per line).
  const wrapLines = (ws: AlignWord[]): number[][] => {
    const lines: number[][] = [[]];
    for (let idx = 0; idx < ws.length; idx++) {
      const cur = lines[lines.length - 1]!;
      const cand = [...cur.map((j) => ws[j]!.text.toUpperCase()), ws[idx]!.text.toUpperCase()];
      if (cur.length > 0 && estWidth(cand.join(' '), BODY_SIZE) > LINE_MAX_PX && lines.length < 2) {
        lines.push([idx]);
      } else {
        cur.push(idx);
      }
    }
    return lines;
  };

  // 6. Emit one cue per word; page text stays fixed inside the page, the
  //    spoken word is hot. Cues back-to-back, zero gaps; the last one gets a
  //    0.2s pad. Display-only strip of dangling commas/periods at page and
  //    line ends (v14); "?" stays. T1 has no hook section — all cues 'Body'.
  //    CaptionBlock concatenates span.t WITHOUT separators, so non-first spans
  //    on a line carry their own leading space (same contract as parseCues,
  //    where the space survives inside the ASS text).
  const flat: Array<{ w: AlignWord; page: AlignWord[]; lines: number[][] }> = [];
  for (const p of finalPages) {
    const lines = wrapLines(p);
    for (const w of p) flat.push({ w, page: p, lines });
  }
  const cues: CaptionCue[] = [];
  for (let i = 0; i < flat.length; i++) {
    const { w, page, lines } = flat[i]!;
    const end = i + 1 < flat.length ? flat[i + 1]!.w.start : w.end + END_PAD_S;
    const cueLines: CaptionSpan[][] = lines.map((idxs) =>
      idxs.map((idx, j) => ({
        t:
          (j === 0 ? '' : ' ') +
          (j === idxs.length - 1
            ? page[idx]!.text.toUpperCase().replace(/[,.]+$/, '')
            : page[idx]!.text.toUpperCase()),
        hot: page[idx] === w,
      })),
    );
    cues.push({ start: w.start, end, style: 'Body', lines: cueLines });
  }
  return cues;
}
