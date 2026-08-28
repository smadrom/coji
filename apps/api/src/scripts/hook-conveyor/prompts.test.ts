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
  test('subject "man" swaps the subject noun across scene and purity blocks', () => {
    const prompt = contactSheetPrompt({
      id: 'H03V01',
      persona: 'brown skin, short beard',
      background: 'home garage gym',
      line: 'irrelevant here',
      subject: 'man',
    });
    expect(prompt).toContain('A 30-year-old American man with brown skin, short beard');
    expect(prompt).toContain('exact same man with identical face');
    expect(prompt).toContain("the man's eye color");
    expect(prompt).not.toContain('exact same woman');
  });
});

describe('videoPrompt', () => {
  test('default (woman): frozen-stare choreography with the line verbatim in beat three', () => {
    const prompt = videoPrompt('hey, look at this!');
    expect(prompt).toBe(
      'Handheld front-camera selfie at home. ' +
        'She stares at one point off to the side in surprise — eyes wide and still, emotion playing on her face, hand pressed to her chest. ' +
        'She leans in slightly toward it and squints a little, without turning her head or moving her eyes around. ' +
        'Then she turns her whole head to the camera, brings her open palm to her cheek, and says: "hey, look at this!" ' +
        'Subtle realistic motion, stable identity and background.',
    );
  });
  test('man: same choreography with he/his pronouns', () => {
    const prompt = videoPrompt('hey, look at this!', 'man');
    expect(prompt).toBe(
      'Handheld front-camera selfie at home. ' +
        'He stares at one point off to the side in surprise — eyes wide and still, emotion playing on his face, hand pressed to his chest. ' +
        'He leans in slightly toward it and squints a little, without turning his head or moving his eyes around. ' +
        'Then he turns his whole head to the camera, brings his open palm to his cheek, and says: "hey, look at this!" ' +
        'Subtle realistic motion, stable identity and background.',
    );
  });
});
