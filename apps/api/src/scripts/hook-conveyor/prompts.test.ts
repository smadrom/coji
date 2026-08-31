import { describe, expect, test } from 'bun:test';
import {
  ORIGINAL_SCENE_PROMPT,
  PERSONA_PARAGRAPH,
  PURITY_BLOCK,
  contactSheetPrompt,
  videoPrompt,
  videoShots,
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
  test('default (woman): frozen-beat choreography (fcfd632 wording) with the line verbatim', () => {
    const prompt = videoPrompt('hey, look at this!');
    expect(prompt).toBe(
      'Handheld front-camera selfie at home. ' +
        'She looks ahead in surprise, frozen, holding the reaction, hand on her chest. ' +
        'Then she turns her face to the camera, brings her open palm to her cheek, and says: "hey, look at this!" ' +
        'Subtle realistic motion, stable identity and background.',
    );
  });
  test('man: same choreography with he/his pronouns', () => {
    const prompt = videoPrompt('hey, look at this!', 'man');
    expect(prompt).toBe(
      'Handheld front-camera selfie at home. ' +
        'He looks ahead in surprise, frozen, holding the reaction, hand on his chest. ' +
        'Then he turns his face to the camera, brings his open palm to his cheek, and says: "hey, look at this!" ' +
        'Subtle realistic motion, stable identity and background.',
    );
  });
});

describe('videoShots', () => {
  test('two shots, 2s + 3s; the line lives ONLY in shot 2', () => {
    const shots = videoShots('giiirl… what is that?');
    expect(shots).toHaveLength(2);
    expect(shots[0]!.duration).toBe('2');
    expect(shots[1]!.duration).toBe('3');
    // Shot 1: the fcfd632 frozen beat, no speech cue at all.
    expect(shots[0]!.prompt).toContain('looks ahead in surprise, frozen, holding the reaction');
    expect(shots[0]!.prompt).not.toContain('says');
    expect(shots[0]!.prompt).not.toContain('giiirl');
    // Shot 2: turn + the line verbatim.
    expect(shots[1]!.prompt).toContain('turns her face to the camera');
    expect(shots[1]!.prompt).toContain('brings her open palm to her cheek');
    expect(shots[1]!.prompt).toContain('says: "giiirl… what is that?"');
  });
  test('man subject swaps pronouns in both shots', () => {
    const shots = videoShots('bro… are you seeing this?', 'man');
    expect(shots[0]!.prompt).toContain('He looks ahead in surprise');
    expect(shots[0]!.prompt).toContain('hand on his chest');
    expect(shots[1]!.prompt).toContain('He turns his face to the camera');
    expect(shots[1]!.prompt).toContain('brings his open palm to his cheek');
    expect(shots[1]!.prompt).toContain('says: "bro… are you seeing this?"');
  });
});

describe('contactSheetPrompt gaze', () => {
  const variant = { id: 'H01V03', persona: 'olive skin, wavy hair', background: 'living room', line: 'wait, what is that?' };
  test('omitted gaze keeps the byte-identical left-gaze prompt', () => {
    const prompt = contactSheetPrompt(variant);
    expect(prompt).toContain('turned off to her LEFT');
    expect(prompt).toContain('from that same left side');
  });
  test('gaze "right" mirrors the off-camera side only', () => {
    const prompt = contactSheetPrompt({ ...variant, gaze: 'right' as const });
    expect(prompt).toContain('turned off to her RIGHT');
    expect(prompt).toContain('from that same right side');
    expect(prompt).not.toContain('her LEFT');
    expect(prompt).toContain('identical and NOT mirrored');
  });
  test('gaze "right" + man swaps both pronouns and side', () => {
    const prompt = contactSheetPrompt({ ...variant, subject: 'man' as const, gaze: 'right' as const });
    expect(prompt).toContain('turned off to his RIGHT');
    expect(prompt).toContain('from that same right side');
  });
});
