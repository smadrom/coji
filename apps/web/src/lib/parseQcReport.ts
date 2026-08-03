/**
 * Parse the render failureMessage of an AD render: tech-QC failures are a
 * JSON array of {rule, expected, actual} (see apps/api render-qc). Anything
 * else (plain provider error text) → null, and the UI shows the generic
 * failure banner instead.
 */

export interface QcFailureItem {
  rule: string;
  expected: string;
  actual: string;
}

export function parseQcFailures(message: string | null | undefined): QcFailureItem[] | null {
  if (!message) return null;
  try {
    const parsed = JSON.parse(message) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const items = parsed.filter(
      (x): x is QcFailureItem =>
        typeof x === 'object' &&
        x !== null &&
        typeof (x as { rule?: unknown }).rule === 'string' &&
        typeof (x as { expected?: unknown }).expected === 'string' &&
        typeof (x as { actual?: unknown }).actual === 'string',
    );
    return items.length === parsed.length ? items : null;
  } catch {
    return null;
  }
}
