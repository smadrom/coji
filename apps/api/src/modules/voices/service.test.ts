/**
 * Voices-service provider selection: under ANIMATION_PROVIDER=kling the
 * catalog is the curated Kling en list; otherwise the curated HeyGen list.
 * env.animationProvider is read at service-construction time.
 */
import { describe, expect, it } from 'bun:test';
import { KlingStaticVoicesProvider } from '@coji/shared/providers';
import { KLING_VOICES, VOICE_DEFAULTS } from '@coji/shared/style';
import { createVoicesService, resolveVoicesProvider } from './service.ts';

describe('resolveVoicesProvider', () => {
  it('defaults to the HeyGen curated list when ANIMATION_PROVIDER is not kling', async () => {
    // CI/test env never sets ANIMATION_PROVIDER=kling.
    const voices = await createVoicesService(resolveVoicesProvider()).list();
    expect(voices.map((v) => v.id)).toContain(VOICE_DEFAULTS['en-US'].female);
  });
});

describe('createVoicesService with the kling provider', () => {
  it('serves the kling catalog (en-US locale entries)', async () => {
    const voices = await createVoicesService(new KlingStaticVoicesProvider()).list();
    expect(voices).toHaveLength(KLING_VOICES.length);
    expect(voices.map((v) => v.id)).toEqual(KLING_VOICES.map((v) => v.id));
  });
});
