// apps/api/src/scripts/hook-conveyor/run-hook-batch.ts
/** Hook conveyor orchestrator. Fully automatic: frames -> video -> STS re-voice
 *  -> final.mp4. No human gates (user decision 2026-08-28). Idempotent:
 *  output/hooks/<id>/state.json is the single source of truth; re-runs resume
 *  and never repay a completed step.
 *
 *  Run: bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json [--dry-run] [--max-spend 10]
 */
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadBatchFile, type HookVariant } from './batch.ts';
import { initialState, loadState, nextAction, saveState, type VariantState } from './state.ts';
import { generateFrames } from './stages/frames.ts';
import { stsRevoice } from './stages/revoice.ts';
import { generateVideo } from './stages/video.ts';
import { loadEnvChain, safeDiagnostic } from './util.ts';

// This file sits one level deeper than the old CLIs: five levels up, not four.
const ROOT = resolve(import.meta.dir, '../../../../..');
/** Quoted cost per paid stage, used by --dry-run and --max-spend. */
const QUOTED_COST_USD = { frames: 0.14, video: 0.63, revoice: 0.01 } as const;

interface Args {
  batch: string;
  dryRun: boolean;
  maxSpend: number | null;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    if (i < 0) return null;
    const value = argv[i + 1];
    // Fail loud: a missing value (or the next flag swallowed as one) must not
    // silently degrade — a trailing --max-spend would otherwise uncap the run.
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`USAGE: ${flag} needs a value`);
    }
    return value;
  };
  const batch = get('--batch');
  if (!batch) {
    throw new Error('USAGE: --batch <hooks-batch.json> [--dry-run] [--max-spend N]');
  }
  const maxSpendRaw = get('--max-spend');
  const maxSpend = maxSpendRaw === null ? null : Number(maxSpendRaw);
  if (maxSpend !== null && (!Number.isFinite(maxSpend) || maxSpend <= 0)) {
    throw new Error('USAGE: --max-spend must be a positive number');
  }
  return { batch, dryRun: argv.includes('--dry-run'), maxSpend };
}

/** Runs one stage of one variant; updates state in place. Caller persists. */
async function runStage(
  state: VariantState,
  stage: 'frames' | 'video' | 'revoice',
  variant: HookVariant,
): Promise<void> {
  const dir = resolve(ROOT, 'output/hooks', state.id);
  await mkdir(dir, { recursive: true });
  const persist = () => saveState(dir, state);
  if (stage === 'frames') {
    // Free resume: if a raw already exists from a crashed run, re-crop it.
    const result = await generateFrames({
      outDir: dir,
      variant,
      fromRaw: state.artifacts.framesRaw,
      onRawWritten: async (p) => {
        state.artifacts.framesRaw = p;
        await persist();
      },
    });
    if (!result) throw new Error('frames stage returned null outside dry-run');
    state.artifacts.framesRaw = result.rawPath;
    state.artifacts.frames = result.reviewPath;
    state.spendUsd += result.exactCostUsd ?? QUOTED_COST_USD.frames;
    state.stage = 'video';
    return;
  }
  if (stage === 'video') {
    const framesManifest = JSON.parse(
      await Bun.file(resolve(dir, 'frames-manifest.json')).text(),
    ) as { frames: { START: { path: string; sha256: string }; END: { path: string } } };
    const result = await generateVideo({
      startFramePath: framesManifest.frames.START.path,
      startFrameSha256: framesManifest.frames.START.sha256,
      endFramePath: framesManifest.frames.END.path,
      line: variant.line,
      subject: variant.subject,
      outDir: dir,
      storagePrefix: `hook-conveyor/${state.id}`,
      resumeRequestId: state.requestIds.video,
      onRequestId: async (id) => {
        state.requestIds.video = id;
        await persist();
      },
    });
    state.artifacts.video = result.videoPath;
    state.spendUsd += result.quotedCostUsd;
    state.stage = 'revoice';
    return;
  }
  // revoice = ElevenLabs STS on the Kling native track + mux back. Voice comes
  // from the variant (default Matilda); no lipsync, no onset measurement.
  const result = await stsRevoice({
    videoPath: state.artifacts.video!,
    voiceId: variant.voice,
    outDir: dir,
  });
  state.artifacts.final = result.finalPath;
  state.spendUsd += QUOTED_COST_USD.revoice;
  state.stage = 'done';
}

async function main(): Promise<void> {
  await loadEnvChain(ROOT);
  const args = parseArgs(Bun.argv.slice(2));
  const variants = await loadBatchFile(args.batch);

  if (args.dryRun) {
    const perVariant = QUOTED_COST_USD.frames + QUOTED_COST_USD.video + QUOTED_COST_USD.revoice;
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          // Visible ROOT regression guard: must be <repo>/output/hooks, never apps/output/hooks.
          outputRoot: resolve(ROOT, 'output/hooks'),
          variants: variants.map((v) => v.id),
          quotedPerVariantUsd: perVariant,
          quotedTotalUsd: Number((perVariant * variants.length).toFixed(2)),
          maxSpendUsd: args.maxSpend,
          paidCalls: 0,
        },
        null,
        2,
      ),
    );
    return;
  }

  // Batch-wide spend guard: existing states count toward the budget.
  const states = new Map<string, VariantState>();
  let batchSpend = 0;
  for (const v of variants) {
    const dir = resolve(ROOT, 'output/hooks', v.id);
    const state = (await loadState(dir)) ?? initialState(v.id);
    states.set(v.id, state);
    batchSpend += state.spendUsd;
  }

  for (const v of variants) {
    const state = states.get(v.id)!;
    const dir = resolve(ROOT, 'output/hooks', v.id);
    for (;;) {
      const action = nextAction(state);
      if (action.type === 'done') break;
      const quoted = QUOTED_COST_USD[action.stage];
      if (args.maxSpend !== null && batchSpend + quoted > args.maxSpend) {
        console.log(
          `[budget] stopping: $${batchSpend.toFixed(2)} spent, next stage ${action.stage} quotes $${quoted} over --max-spend $${args.maxSpend}`,
        );
        break;
      }
      state.failed = null;
      await saveState(dir, state);
      try {
        await runStage(state, action.stage, v);
      } catch (error) {
        state.failed = {
          at: new Date().toISOString(),
          stage: action.stage,
          message: error instanceof Error ? error.message : String(error),
        };
        await saveState(dir, state);
        console.error(`[failed] ${v.id}@${action.stage}: ${safeDiagnostic(error)}`);
        break; // next variant
      }
      batchSpend = [...states.values()].reduce((sum, s) => sum + s.spendUsd, 0);
      await saveState(dir, state);
    }
  }

  console.log(
    JSON.stringify(
      {
        variants: variants.map((v) => {
          const s = states.get(v.id)!;
          return {
            id: v.id,
            stage: s.stage,
            failed: s.failed?.message ?? null,
            spendUsd: Number(s.spendUsd.toFixed(3)),
          };
        }),
        batchSpendUsd: Number(batchSpend.toFixed(3)),
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(safeDiagnostic(error));
  process.exitCode = 1;
});
