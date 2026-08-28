// apps/api/src/scripts/hook-conveyor/state.test.ts
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialState, loadState, nextAction, saveState, type StageName } from './state.ts';

let dir = '';
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = '';
});

describe('nextAction', () => {
  test('fresh state runs frames', () => {
    expect(nextAction(initialState('H02V01'))).toEqual({ type: 'run', stage: 'frames' });
  });
  test('after frames the gate waits for a human verdict', () => {
    const s = { ...initialState('H02V01'), stage: 'gate' as const };
    expect(nextAction(s)).toEqual({ type: 'await-gate' });
  });
  test('accepted gate runs video; rejected gate is terminal', () => {
    const accepted = { ...initialState('H02V01'), stage: 'gate' as const };
    accepted.gate = { accepted: true, note: null, at: 'x' };
    expect(nextAction(accepted)).toEqual({ type: 'run', stage: 'video' });
    const rejected = { ...initialState('H02V01'), stage: 'gate' as const };
    rejected.gate = { accepted: false, note: 'eyes differ', at: 'x' };
    expect(nextAction(rejected)).toEqual({ type: 'done' });
  });
  test('a failed stage is retried, not skipped', () => {
    const s = { ...initialState('H02V01'), stage: 'video' as const };
    s.failed = { at: 'x', stage: 'video', message: 'fal timeout' };
    expect(nextAction(s)).toEqual({ type: 'run', stage: 'video' });
  });
  test('done stays done', () => {
    expect(nextAction({ ...initialState('H02V01'), stage: 'done' as const })).toEqual({
      type: 'done',
    });
  });
  test('an unknown (hand-corrupted) stage fails loud', () => {
    const s = { ...initialState('H02V01'), stage: 'bogus' as StageName };
    expect(() => nextAction(s)).toThrow('STATE_INVALID: unknown stage');
  });
});

describe('save/load roundtrip', () => {
  test('persists and reloads the full state', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hook-state-'));
    expect(await loadState(dir)).toBeNull();
    const s = initialState('H02V01');
    s.spendUsd = 0.14;
    await saveState(dir, s);
    const loaded = await loadState(dir);
    if (!loaded) throw new Error('expected persisted state');
    expect(loaded.id).toBe('H02V01');
    expect(loaded.spendUsd).toBe(0.14);
    expect(loaded.updatedAt >= s.updatedAt).toBe(true);
  });
});
