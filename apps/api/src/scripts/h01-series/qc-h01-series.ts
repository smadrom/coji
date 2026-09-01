/**
 * QC pass over the 15 fresh MiniMax H01-series hook clips
 * (output/hooks/h01-series/*.mp4, 5 variants x 3 takes).
 *
 * For every clip runs the conveyor qcVideo stage (extract audio, measure
 * speech onset informationally, transcribe via OpenRouter Gemini ~$0.002,
 * compare against the variant's expected line), writes the verdict to
 *   output/hooks/h01-series/qc/<file>.qc.json
 * plus an aggregate
 *   output/hooks/h01-series/qc/qc-summary.json
 *
 *   bun apps/api/src/scripts/h01-series/qc-h01-series.ts
 */
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { qcVideo, type QcVerdict } from '../hook-conveyor/stages/qc.ts';
import { loadEnvChain } from '../hook-conveyor/util.ts';

const ROOT = resolve(import.meta.dir, '../../../../..');
const SERIES_DIR = resolve(ROOT, 'output/hooks/h01-series');
const QC_DIR = join(SERIES_DIR, 'qc');
const PROMPT_VERSION = 'h3-t4-no-pause';

const EXPECTED_LINES: Record<string, string> = {
  H01V01: 'giiirl, what is that?',
  H01V02: 'hold up, what is that?',
  H01V03: 'wait, what is that?',
  H01V04: 'okay, what is that?',
  H01V05: 'no seriously, what is that?',
};

interface QcSummaryEntry extends QcVerdict {
  file: string;
  variant: string;
}

async function main(): Promise<void> {
  await loadEnvChain(ROOT);
  await mkdir(QC_DIR, { recursive: true });

  const files = (await readdir(SERIES_DIR))
    .filter((f) => /^H01V\d+_take\d+_.*\.mp4$/.test(f))
    .sort();
  if (files.length !== 15) {
    throw new Error(`expected 15 hook clips in ${SERIES_DIR}, found ${files.length}`);
  }

  const summary: QcSummaryEntry[] = [];
  let totalCostUsd = 0;
  for (const file of files) {
    const variant = file.slice(0, 6);
    const expectedLine = EXPECTED_LINES[variant!];
    if (!expectedLine) throw new Error(`no expected line for ${file}`);
    const videoPath = join(SERIES_DIR, file);
    console.log(`QC ${file} ...`);
    const verdict = await qcVideo({ videoPath, outDir: QC_DIR, expectedLine, promptVersion: PROMPT_VERSION });
    // qcVideo leaves source_audio.wav in outDir; rename per clip to avoid overwrite.
    await rename(join(QC_DIR, 'source_audio.wav'), join(QC_DIR, `${file}.source_audio.wav`));
    const entry: QcSummaryEntry = { file, variant, ...verdict };
    await writeFile(join(QC_DIR, `${file}.qc.json`), `${JSON.stringify(entry, null, 2)}\n`);
    totalCostUsd += verdict.costUsd;
    summary.push(entry);
    console.log(
      `  ok=${verdict.ok} onset=${verdict.speechOnsetSec} transcript="${verdict.transcript}"${
        verdict.reasons.length ? ` reasons=${verdict.reasons.join('; ')}` : ''
      }`,
    );
  }

  const summaryDoc = {
    createdAt: new Date().toISOString(),
    promptVersion: PROMPT_VERSION,
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
    entries: summary,
  };
  await writeFile(join(QC_DIR, 'qc-summary.json'), `${JSON.stringify(summaryDoc, null, 2)}\n`);
  console.log(`done. total cost $${totalCostUsd.toFixed(4)}; summary -> ${join(QC_DIR, 'qc-summary.json')}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
