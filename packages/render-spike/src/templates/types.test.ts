import { describe, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadManifest,
  loadTemplateConfig,
  validateManifestStructure,
  validateTemplateConfig,
} from './types.ts';

const HERE = resolve(import.meta.dir);

describe('validateTemplateConfig', () => {
  test('t1.json on disk passes structural validation', () => {
    const raw = JSON.parse(readFileSync(join(HERE, 't1.json'), 'utf8'));
    expect(validateTemplateConfig(raw)).toEqual([]);
  });

  test('rejects bad fps / dimensions / audio', () => {
    const base = {
      id: 't1',
      fps: 30,
      width: 1080,
      height: 1920,
      disclosureBarPx: 80,
      audio: {
        masterTargetLufs: -10,
        masterToleranceLu: 1,
        bedBelowNarrationLu: 9,
        sampleRate: 48000,
      },
    };
    expect(validateTemplateConfig({ ...base, fps: 0 })).toContain('fps must be > 0');
    expect(validateTemplateConfig({ ...base, width: 0 })[0]).toContain('width');
    expect(
      validateTemplateConfig({ ...base, audio: { ...base.audio, sampleRate: 0 } })[0],
    ).toContain('sampleRate');
    expect(validateTemplateConfig({ ...base, id: '' })[0]).toContain('id');
  });
});

describe('validateManifestStructure', () => {
  test('manifest.example.json on disk passes structural validation', () => {
    const raw = JSON.parse(readFileSync(join(HERE, 'manifest.example.json'), 'utf8'));
    expect(validateManifestStructure(raw)).toEqual([]);
  });

  test('rejects empty videoId / negative start / empty transcript / empty voiceId', () => {
    const base = JSON.parse(readFileSync(join(HERE, 'manifest.example.json'), 'utf8'));
    expect(validateManifestStructure({ ...base, videoId: '' })[0]).toContain('videoId');
    expect(
      validateManifestStructure({ ...base, slots: { ...base.slots, gameplayStartSec: -1 } })[0],
    ).toContain('gameplayStartSec');
    expect(validateManifestStructure({ ...base, transcript: '' })[0]).toContain('transcript');
    expect(
      validateManifestStructure({ ...base, slots: { ...base.slots, voiceId: '' } })[0],
    ).toContain('voiceId');
  });

  test('rejects a videoId that is unsafe as a directory name', () => {
    const base = JSON.parse(readFileSync(join(HERE, 'manifest.example.json'), 'utf8'));
    expect(validateManifestStructure({ ...base, videoId: '../evil' })[0]).toContain('videoId');
  });

  test('rejects dot-only videoId (path traversal via "." / "..")', () => {
    const base = JSON.parse(readFileSync(join(HERE, 'manifest.example.json'), 'utf8'));
    expect(validateManifestStructure({ ...base, videoId: '.' })[0]).toContain('videoId');
    expect(validateManifestStructure({ ...base, videoId: '..' })[0]).toContain('videoId');
    expect(validateManifestStructure({ ...base, videoId: '...' })[0]).toContain('videoId');
  });
});

describe('loaders', () => {
  test('loadTemplateConfig reads t1.json', () => {
    const c = loadTemplateConfig(HERE, 't1');
    expect(c.fps).toBe(30);
    expect(c.audio.masterTargetLufs).toBe(-10);
  });

  test('loadManifest throws with the error list on an invalid manifest', () => {
    const tmp = join(HERE, '__bad_manifest.test-fixture.json');
    writeFileSync(tmp, JSON.stringify({ videoId: '', template: 't1', slots: {}, transcript: '' }));
    try {
      expect(() => loadManifest(tmp)).toThrow(/videoId/);
    } finally {
      rmSync(tmp, { force: true });
    }
  });
});
