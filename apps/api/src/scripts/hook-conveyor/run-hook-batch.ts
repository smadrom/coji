// apps/api/src/scripts/hook-conveyor/run-hook-batch.ts
/** Hook conveyor orchestrator. Fully automatic: frames -> video -> STS re-voice
 *  -> final.mp4. No human gates (user decision 2026-08-28). Idempotent:
 *  output/hooks/<id>/state.json is the single source of truth; re-runs resume
 *  and never repay a completed step.
 *
 *  Run: bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json [--dry-run] [--max-spend 10] [--video-model kling|h3max]
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadBatchFile, type HookVariant } from './batch.ts';
import { initialState, loadState, nextAction, saveState, type VariantState } from './state.ts';
import { generateFrames } from './stages/frames.ts';
import { qcVideo } from './stages/qc.ts';
import { stsRevoice } from './stages/revoice.ts';
import { VIDEO_PROMPTS } from './prompts.ts';
import { generateVideo, quotedVideoCostUsd, VIDEO_MODELS, type VideoModelId } from './stages/video.ts';
import { loadEnvChain, safeDiagnostic } from './util.ts';

// This file sits one level deeper than the old CLIs: five levels up, not four.
const ROOT = resolve(import.meta.dir, '../../../../..');
/** Quoted cost per paid stage, used by --dry-run and --max-spend.
 *  frames/revoice are model-independent; video is quoted per --video-model. */
function quotedCosts(videoModel: VideoModelId): { frames: number; video: number; revoice: number } {
  return { frames: 0.14, video: quotedVideoCostUsd(videoModel), revoice: 0.01 };
}
/** QC re-roll bound: at most this many CONSECUTIVE rejected takes before
 *  giving up (a pass resets the streak; lifetime take count is irrelevant —
 *  probes run dozens of takes). */
const MAX_QC_FAILURES = 3;

/** Take dir for one paid video attempt (user decision 2026-08-31: every
 *  take lives in its own take<N>/ from birth — the variant root holds only
 *  frames + state.json; a re-roll can never overwrite a previous take). */
function takeDirOf(dir: string, take: number): string {
  return resolve(dir, `take${take}`);
}

interface Args {
  batch: string;
  dryRun: boolean;
  maxSpend: number | null;
  videoModel: VideoModelId;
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
  const videoModelRaw = get('--video-model') ?? 'kling';
  if (!(videoModelRaw in VIDEO_MODELS)) {
    throw new Error(`USAGE: --video-model must be one of ${Object.keys(VIDEO_MODELS).join(', ')}`);
  }
  return { batch, dryRun: argv.includes('--dry-run'), maxSpend, videoModel: videoModelRaw as VideoModelId };
}

/** Runs one stage of one variant; updates state in place. Caller persists. */
async function runStage(
  state: VariantState,
  stage: 'frames' | 'video' | 'revoice',
  variant: HookVariant,
  videoModel: VideoModelId,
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
    state.spendUsd += result.exactCostUsd ?? quotedCosts(videoModel).frames;
    state.stage = 'video';
    return;
  }
  if (stage === 'video') {
    const framesManifest = JSON.parse(
      await Bun.file(resolve(dir, 'frames-manifest.json')).text(),
    ) as { frames: { START: { path: string; sha256: string }; END: { path: string } } };
    // Every take is BORN in its own take<N>/ — the variant root holds only
    // frames + state.json; a re-roll can never overwrite a previous take.
    const take = (state.attempts?.video ?? 0) + 1;
    const takeDir = takeDirOf(dir, take);
    await mkdir(takeDir, { recursive: true });
    const result = await generateVideo({
      startFramePath: framesManifest.frames.START.path,
      startFrameSha256: framesManifest.frames.START.sha256,
      endFramePath: framesManifest.frames.END.path,
      line: variant.line,
      subject: variant.subject,
      outDir: takeDir,
      storagePrefix: `hook-conveyor/${state.id}`,
      resumeRequestId: state.requestIds.video,
      model: videoModel,
      onRequestId: async (id) => {
        state.requestIds.video = id;
        await persist();
      },
    });
    state.artifacts.video = result.videoPath;
    state.spendUsd += result.quotedCostUsd;

    // Automated QC (user decision 2026-08-31): TEXT only — transcript must
    // equal the line (timing gate removed: silencedetect confuses breath with
    // speech; full review via neural net later). A defect stays in its
    // take<N>/ and the stage re-rolls, bounded by MAX_QC_FAILURES and
    // --max-spend.
    const qc = await qcVideo({
      videoPath: result.videoPath,
      outDir: takeDir,
      expectedLine: variant.line,
      promptVersion: VIDEO_PROMPTS[videoModel].active,
    });
    state.spendUsd += qc.costUsd;
    await writeFile(join(takeDir, 'qc.json'), JSON.stringify(qc, null, 2));
    state.attempts = { ...state.attempts, video: take };
    if (!qc.ok) {
      state.qcFailures = (state.qcFailures ?? 0) + 1;
      delete state.artifacts.video;
      delete state.requestIds.video; // next take must be a fresh paid request
      await persist();
      if (state.qcFailures >= MAX_QC_FAILURES) {
        throw new Error(`QC failed ${state.qcFailures} takes in a row: ${qc.reasons.join('; ')}`);
      }
      state.stage = 'video'; // stay: the stage loop re-rolls immediately
      console.warn(`[qc] ${state.id} take${take} rejected: ${qc.reasons.join('; ')} — re-rolling`);
      return;
    }
    state.qcFailures = 0;
    state.stage = 'revoice';
    return;
  }
  // revoice = ElevenLabs STS on the Kling native track + mux back. Voice comes
  // from the variant (default Matilda); no lipsync, no onset measurement.
  const result = await stsRevoice({
    videoPath: state.artifacts.video!,
    voiceId: variant.voice,
    outDir: takeDirOf(dir, state.attempts?.video ?? 1),
  });
  state.artifacts.final = result.finalPath;
  state.spendUsd += quotedCosts(videoModel).revoice;
  state.stage = 'done';
}

async function main(): Promise<void> {
  await loadEnvChain(ROOT);
  const args = parseArgs(Bun.argv.slice(2));
  const variants = await loadBatchFile(args.batch);

  if (args.dryRun) {
    const costs = quotedCosts(args.videoModel);
    const perVariant = costs.frames + costs.video + costs.revoice;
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
      const quoted = quotedCosts(args.videoModel)[action.stage];
      if (args.maxSpend !== null && batchSpend + quoted > args.maxSpend) {
        console.log(
          `[budget] stopping: $${batchSpend.toFixed(2)} spent, next stage ${action.stage} quotes $${quoted} over --max-spend $${args.maxSpend}`,
        );
        break;
      }
      state.failed = null;
      await saveState(dir, state);
      try {
        await runStage(state, action.stage, v, args.videoModel);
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
