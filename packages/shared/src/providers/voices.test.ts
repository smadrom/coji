import { describe, expect, it } from 'bun:test';
import { KLING_VOICES } from '../style/presets.ts';
import { KlingStaticVoicesProvider } from './voices.ts';

describe('KlingStaticVoicesProvider', () => {
  it('lists the curated kling voices as en-US Voice entries', async () => {
    const voices = await new KlingStaticVoicesProvider().list();
    expect(voices).toHaveLength(KLING_VOICES.length);
    for (const v of voices) {
      expect(v.locale).toBe('en-US');
      expect(KLING_VOICES.map((k) => k.id)).toContain(v.id);
      expect(v.gender).toBe(KLING_VOICES.find((k) => k.id === v.id)?.gender);
    }
  });
});
