/**
 * Pure helpers for the ad-brief editor's VO table (bun:test-able, zero React).
 * The server re-runs the compliance lint on every save — client validation is
 * only UX (catch empty lines / broken timing before the round-trip).
 */

export interface BeatDraft {
  idx: number;
  timeFrom: number;
  timeTo: number;
  voLine: string;
  avatarAction: string;
  uiTemplate: 'none' | 'balance' | 'paypal';
}

/** Re-number beats by position (call before save so idx === 1-based order). */
export function reindexBeats<T extends BeatDraft>(beats: T[]): T[] {
  return beats.map((b, i) => ({ ...b, idx: i + 1 }));
}

export interface BeatRowError {
  beatIdx: number;
  message: string;
}

/** Per-row sanity checks (the compliance lint itself is server-side). */
export function validateBeats(beats: BeatDraft[]): BeatRowError[] {
  const errors: BeatRowError[] = [];
  for (const b of beats) {
    if (!b.voLine.trim()) errors.push({ beatIdx: b.idx, message: 'VO line is empty' });
    if (!(b.timeFrom < b.timeTo))
      errors.push({ beatIdx: b.idx, message: 'timeFrom must be < timeTo' });
  }
  return errors;
}

/** "42.5" → 4250; null on unparseable input. */
export function dollarsToCents(value: string): number | null {
  const n = Number(value);
  if (!Number.isFinite(n) || value.trim() === '') return null;
  return Math.round(n * 100);
}

/** 4200 → "42.00" (input value for the balance field). */
export function centsToDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}
