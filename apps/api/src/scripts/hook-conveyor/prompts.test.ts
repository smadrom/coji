import { describe, expect, test } from 'bun:test';
import {
  ORIGINAL_SCENE_PROMPT,
  PERSONA_PARAGRAPH,
  PURITY_BLOCK,
  contactSheetPrompt,
  videoPrompt,
} from './prompts.ts';

describe('contactSheetPrompt', () => {
  test('without a variant returns the byte-identical historical prompt', () => {
    const prompt = contactSheetPrompt();
    expect(prompt).toBe(`${ORIGINAL_SCENE_PROMPT}\n\n${PURITY_BLOCK}`);
    expect(prompt).toContain(PERSONA_PARAGRAPH);
  });
  test('with a variant swaps ONLY the persona paragraph', () => {
    const variant = {
      id: 'H02V01',
      persona: 'long dark curly hair, green eyes',
      background: 'cozy kitchen, morning light',
      line: 'irrelevant here',
    };
    const prompt = contactSheetPrompt(variant);
    expect(prompt).toContain('long dark curly hair, green eyes');
    expect(prompt).toContain('cozy kitchen, morning light');
    expect(prompt).not.toContain(PERSONA_PARAGRAPH);
    // Everything else stays fixed: layout, choreography, identity lock, purity.
    expect(prompt).toContain('LEFT / START: strong spontaneous surprise');
    expect(prompt).toContain('identical face, hairstyle and eye color');
    expect(prompt.endsWith(PURITY_BLOCK)).toBe(true);
  });
  test('a persona containing "$&" is inserted literally, not as a replace pattern', () => {
    const prompt = contactSheetPrompt({
      id: 'H02V01',
      persona: 'green eyes, tattoo reading $&',
      background: 'cozy kitchen',
      line: 'irrelevant here',
    });
    expect(prompt).toContain('tattoo reading $&');
    expect(prompt).not.toContain(PERSONA_PARAGRAPH);
  });
});

describe('videoPrompt', () => {
  test('is the fixed four-beat recipe with the line verbatim in beat three', () => {
    const prompt = videoPrompt('hey, look at this!');
    expect(prompt).toBe(
      'Handheld front-camera selfie at home. ' +
        'She looks ahead in surprise, frozen, holding the reaction, hand on her chest. ' +
        'Then she turns her face to the camera, brings her open palm to her cheek, and says: "hey, look at this!" ' +
        'Subtle realistic motion, stable identity and background.',
    );
  });
});
