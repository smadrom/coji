// apps/api/src/scripts/hook-conveyor/state.ts
/** Per-variant state: output/hooks/<id>/state.json. The orchestrator is
 *  idempotent because this file is the single source of truth: current stage,
 *  paid requestIds, spend. Fully automatic — no human gates (user decision
 *  2026-08-28). */
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type StageName = 'frames' | 'video' | 'revoice' | 'done';

export interface VariantState {
  schemaVersion: 1;
  id: string;
  /** Next stage to run. */
  stage: StageName;
  failed: { at: string; stage: StageName; message: string } | null;
  spendUsd: number;
  /** stage name -> fal requestId, persisted BEFORE polling. */
  requestIds: Record<string, string>;
  /** stage name -> primary artifact path. */
  artifacts: Record<string, string>;
  /** stage name -> how many paid takes ran (QC re-rolls count up). Optional:
   *  state files written before QC exists simply lack it. */
  attempts?: Record<string, number>;
  /** Consecutive QC rejections; reset to 0 on a pass. The re-roll cap counts
   *  the STREAK, not lifetime takes (manual probe resets push attempts far
   *  past the cap — the 2026-08-31 take11 stop proved lifetime counting is
   *  wrong). */
  qcFailures?: number;
  updatedAt: string;
}

export type Action = { type: 'run'; stage: 'frames' | 'video' | 'revoice' } | { type: 'done' };

export function initialState(id: string): VariantState {
  return {
    schemaVersion: 1,
    id,
    stage: 'frames',
    failed: null,
    spendUsd: 0,
    requestIds: {},
    artifacts: {},
    attempts: {},
    updatedAt: new Date().toISOString(),
  };
}

export function nextAction(state: VariantState): Action {
  if (state.failed) {
    if (state.failed.stage === 'done') {
      throw new Error(`STATE_INVALID: cannot retry stage "done"`);
    }
    return { type: 'run', stage: state.failed.stage };
  }
  switch (state.stage) {
    case 'frames':
      return { type: 'run', stage: 'frames' };
    case 'video':
      return { type: 'run', stage: 'video' };
    case 'revoice':
      return { type: 'run', stage: 'revoice' };
    case 'done':
      return { type: 'done' };
    default:
      // Unreachable for typed states; guards a hand-corrupted state.json.
      throw new Error(`STATE_INVALID: unknown stage "${state.stage as string}"`);
  }
}

export async function loadState(variantDir: string): Promise<VariantState | null> {
  const path = join(variantDir, 'state.json');
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(await Bun.file(path).text()) as VariantState;
  if (parsed.schemaVersion !== 1) {
    throw new Error(`STATE_INVALID: unsupported schemaVersion in ${path}`);
  }
  return parsed;
}

export async function saveState(variantDir: string, state: VariantState): Promise<void> {
  await mkdir(variantDir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  await writeFile(join(variantDir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`);
}
