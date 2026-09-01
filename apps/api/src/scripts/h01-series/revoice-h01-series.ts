/**
 * STS re-voice (ElevenLabs, default Matilda) of the 5 selected H01-series
 * hook takes. Runs the conveyor stsRevoice stage on each
 * output/hooks/h01-series/<variant>/take<N>/hook_h3max_source.mp4 and writes
 * final.mp4 (+ source_audio.wav, revoice_sts.mp3) into the same take dir.
 * ~$0.01 per clip.
 *
 *   bun apps/api/src/scripts/h01-series/revoice-h01-series.ts
 */
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { stsRevoice, QUOTED_REVOLICE_COST_USD } from '../hook-conveyor/stages/revoice.ts';
import { loadEnvChain } from '../hook-conveyor/util.ts';

const ROOT = resolve(import.meta.dir, '../../../../..');
const SERIES_DIR = resolve(ROOT, 'output/hooks/h01-series');

const SELECTION: Record<string, number> = {
  H01V01: 2,
  H01V02: 3,
  H01V03: 5,
  H01V04: 3,
  H01V05: 2,
};

async function main(): Promise<void> {
  await loadEnvChain(ROOT);
  const results: Record<string, { take: number; finalPath: string; finalSha256: string }> = {};
  for (const [variant, take] of Object.entries(SELECTION)) {
    const takeDir = join(SERIES_DIR, variant, `take${take}`);
    console.log(`STS ${variant} take${take} ...`);
    const result = await stsRevoice({
      videoPath: join(takeDir, 'hook_h3max_source.mp4'),
      outDir: takeDir,
    });
    results[variant] = { take, ...result };
    console.log(`  -> ${result.finalPath} sha256=${result.finalSha256.slice(0, 12)}…`);
  }
  const spendUsd = Object.keys(SELECTION).length * QUOTED_REVOLICE_COST_USD;
  await writeFile(
    join(SERIES_DIR, 'revoice-summary.json'),
    `${JSON.stringify({ createdAt: new Date().toISOString(), quotedCostUsd: spendUsd, results }, null, 2)}\n`,
  );
  console.log(`done. quoted spend $${spendUsd.toFixed(2)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
