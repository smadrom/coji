/**
 * CLI for the historical one-off contact-sheet pair runs. Unchanged behavior:
 *   CONTACT_SHEET_DRY_RUN=true bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 *   bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 *   CONTACT_SHEET_FROM_RAW=output/<run>/contact_sheet_raw.jpg bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
 * Logic lives in hook-conveyor/stages/frames.ts; this file is the thin CLI.
 */
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { generateFrames } from './hook-conveyor/stages/frames.ts';
import { loadEnvChain, safeDiagnostic } from './hook-conveyor/util.ts';

const ROOT = resolve(import.meta.dir, '../../../..');

function timestamp(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, '')
    .replace('T', '-');
}

async function main(): Promise<void> {
  await loadEnvChain(ROOT);
  const dryRun =
    process.env.CONTACT_SHEET_DRY_RUN?.trim() === 'true' || Bun.argv.includes('--dry-run');
  const fromRaw = process.env.CONTACT_SHEET_FROM_RAW?.trim();
  const outDir = fromRaw
    ? resolve(dirname_of(fromRaw)) // see below: fromRaw writes next to the raw
    : resolve(ROOT, 'output', `contact-sheet-pair-gemini3-${dryRun ? 'preflight' : 'run'}-${timestamp()}`);
  await mkdir(outDir, { recursive: !fromRaw ? false : true });
  const result = await generateFrames({ outDir, dryRun, fromRaw });
  console.log(JSON.stringify({ dryRun, fromRaw: fromRaw ?? null, result }, null, 2));
}

function dirname_of(path: string): string {
  return path.replace(/[\\/][^\\/]+$/, '');
}

main().catch((error) => {
  console.error(safeDiagnostic(error));
  process.exitCode = 1;
});
