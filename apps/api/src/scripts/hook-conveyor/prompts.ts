/** Fixed prompt blocks + per-variant slot merge. The constants are verbatim
 *  copies from the 2026-08-27 winning runs — do not reword them (the
 *  choreography and purity blocks are what made the runs pass the gate). */
import type { HookVariant } from './batch.ts';

/** The persona/background paragraph inside ORIGINAL_SCENE_PROMPT that the
 *  conveyor swaps per variant. Must match ORIGINAL_SCENE_PROMPT exactly. */
export const PERSONA_PARAGRAPH =
  'A 30-year-old American woman casually films herself at home. Generate a new believable woman, casual outfit and lived-in contemporary American home on every iteration.';

export const ORIGINAL_SCENE_PROMPT = `Create a single 9:8 contact-sheet image consisting of exactly two tall portrait photographs placed side by side.

The canvas is divided vertically into two equal halves:

- LEFT HALF = one complete 9:16 portrait photo
- RIGHT HALF = one complete 9:16 portrait photo

Each photo occupies 50% of the total canvas width and 100% of the total canvas height.

DO NOT make the individual photos square, 1:1, 4:5, or landscape. Both individual panels must be visibly tall smartphone-video frames with an exact 9:16 portrait composition. Do not crop their top or bottom.

These are START and END frames from the same handheld front-camera smartphone video, filmed a few seconds apart.

${PERSONA_PARAGRAPH}

LEFT / START: strong spontaneous surprise, wide eyes, open mouth, one hand instinctively on her chest, her face and eyes turned off to her LEFT, toward the open floor space.

RIGHT / END: exact same woman with identical face, hairstyle and eye color (same iris shade in both frames), same clothes and same room a few seconds later, now facing the phone DIRECTLY, full face and both eyes looking straight into the camera lens, turned from that same left side, with sincere curiosity: brows slightly lifted, eyes engaged with the viewer, one hand raised loosely at chest level with relaxed fingers, mouth fully visible. No peace sign, no V sign, no spread fingers, no waving, no hand touching the face. The subject's body, shoulders and gaze direction must be consistent between the panels — she turns only her head, never flips or mirrors to the opposite side.

The two photos are taken from the exact same camera position and angle: the background layout, furniture and lighting are identical and NOT mirrored between the panels. Only the subject's pose and expression change. It must feel like two frames extracted from one continuous handheld recording, a few seconds apart.

Authentic casual UGC smartphone quality: front-facing wide-angle camera, ordinary available indoor/daylight lighting, slightly imperfect exposure and white balance, natural skin texture, mild smartphone sharpening/compression. No cinematic lighting, no studio photography, no professional color grading.

LAYOUT IS CRITICAL: final canvas = 9:8. Two equal columns. Each column = exactly 9:16. Both portrait frames extend from the very top to the very bottom of the output image.`;

export const PURITY_BLOCK = `CRITICAL OUTPUT PURITY (for frame extraction):
- The two photographs fill the entire canvas edge-to-edge: no outer margins, borders, frames, matte, background canvas, or colored edges anywhere.
- Absolutely no text, letters, words, captions, labels, watermarks, or UI elements anywhere in the image.
- The two panels touch each other directly at the vertical center; at most a thin 2px neutral divider line, no gap.
- Each panel is a complete uncropped 9:16 frame: photo content reaches the exact top and bottom edges of the canvas.
- Identity lock: the woman's eye color, iris shade, face shape and hairstyle must be pixel-consistent between the two panels.`;

/** The spoken line of the historical H01V01 run; default for the old CLIs. */
export const ORIGINAL_LINE = 'giiirl… what is that?';

/** Subject pronouns for the fixed prompt blocks; default woman keeps every
 *  historical prompt byte-identical. */
const SUBJECTS = {
  woman: { noun: 'woman', S: 'She', s: 'she', poss: 'her', reflexive: 'herself' },
  man: { noun: 'man', S: 'He', s: 'he', poss: 'his', reflexive: 'himself' },
} as const;

export function contactSheetPrompt(variant?: HookVariant): string {
  if (!variant) return `${ORIGINAL_SCENE_PROMPT}\n\n${PURITY_BLOCK}`;
  const subj = SUBJECTS[variant.subject ?? 'woman'];
  let scene = ORIGINAL_SCENE_PROMPT.replace(
    PERSONA_PARAGRAPH,
    // Replacer function: persona text like "$&" must stay literal, not be
    // interpreted as a String.replace replacement pattern.
    () =>
      `A 30-year-old American ${subj.noun} with ${variant.persona} casually films ${subj.reflexive} in ${variant.background}. Casual outfit, lived-in contemporary setting.`,
  ).replace('exact same woman', () => `exact same ${subj.noun}`);
  if (scene === ORIGINAL_SCENE_PROMPT) {
    throw new Error('PROMPT_ASSEMBLY_FAILED: persona paragraph not found in scene prompt');
  }
  if (subj.noun !== 'woman') {
    // Pronoun swap for the fixed choreography lines (her chest, her LEFT, she turns).
    scene = scene.replace(/\bher\b/g, () => subj.poss).replace(/\bshe\b/g, () => subj.s);
  }
  if ((variant.gaze ?? 'left') === 'right') {
    // Mirror the off-camera side: START gaze and the END turn origin swap
    // left -> right (cards V01/V03/V05 look right). Geometry lock untouched.
    scene = scene
      .replace(`turned off to ${subj.poss} LEFT`, () => `turned off to ${subj.poss} RIGHT`)
      .replace('from that same left side', () => 'from that same right side');
  }
  const purity =
    subj.noun === 'woman'
      ? PURITY_BLOCK
      : PURITY_BLOCK.replace("the woman's", () => `the ${subj.noun}'s`);
  return `${scene}\n\n${purity}`;
}

/** Choreography: frozen surprise beat, then turn + palm-to-cheek + line.
 *  Rolled back 2026-08-31 to the fcfd632 wording (the version behind the
 *  passing 2026-08-28 morning takes), by explicit user demand: the v3
 *  frozen-stare rewrite let speech onset drift ahead of the head turn. */
function fcfd632VideoPrompt(line: string, subject?: HookVariant['subject']): string {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    'Handheld front-camera selfie at home.',
    `${subj.S} looks ahead in surprise, frozen, holding the reaction, hand on ${subj.poss} chest.`,
    `Then ${subj.s} turns ${subj.poss} face to the camera, brings ${subj.poss} open palm to ${subj.poss} cheek, and says: "${line}"`,
    'Subtle realistic motion, stable identity and background.',
  ].join(' ');
}

/** ARCHIVED 2026-08-31: frozen-stare v3 — speech onset drifted ahead of the
 *  turn (H02V02 take1 defect). Kept only for reproduction. */
function v3FrozenStareVideoPrompt(line: string, subject?: HookVariant['subject']): string {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    'Handheld front-camera selfie at home.',
    `${subj.S} stares at one point off to the side in surprise — eyes wide and still, emotion playing on ${subj.poss} face, hand pressed to ${subj.poss} chest. ${subj.S} leans in slightly toward it, eyes still locked on the same point.`,
    `Then ${subj.s} turns ${subj.poss} whole head to the camera, raises one hand loosely at chest level, and says: "${line}"`,
    'Subtle realistic motion, stable identity and background.',
  ].join(' ');
}

/** MiniMax H3 Max variant: same beats, but with EXPLICIT TIMECODES —
 *  the model reads timestamped direction ("By 00:05.000, ..." in their own
 *  docs example), so the speech onset is a parameter, not a lottery
 *  (user decision 2026-08-31). Silence window 0–2s, turn at ~2s, the line
 *  at 2.5s — comfortably after the QC MIN_SPEECH_ONSET_SEC floor. */
function h3TimestampedVideoPrompt(line: string, subject?: HookVariant['subject']): string {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    'Handheld front-camera selfie at home.',
    `From 00:00.000 to 00:02.000 ${subj.s} looks ahead in surprise, frozen, holding the reaction, hand on ${subj.poss} chest, in complete silence.`,
    `At 00:02.000 ${subj.s} turns ${subj.poss} face to the camera and brings ${subj.poss} open palm to ${subj.poss} cheek.`,
    `At 00:02.500 ${subj.s} says: "${line}"`,
    'Subtle realistic motion, stable identity and background.',
  ].join(' ');
}

function h3ExcitedVideoPrompt(line: string, subject?: HookVariant['subject']): string {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    'Handheld front-camera selfie at home.',
    `From 00:00.000 to 00:02.000 ${subj.s} looks ahead in surprise, frozen, holding the reaction, hand on ${subj.poss} chest, in complete silence.`,
    `At 00:02.000 ${subj.s} turns ${subj.poss} face to the camera and brings ${subj.poss} open palm to ${subj.poss} cheek.`,
    `At 00:02.500 ${subj.s} blurts out in genuine shock, voice high and excited: "${line}"`,
    'Subtle realistic motion, stable identity and background.',
  ].join(' ');
}

/** NOTE 2026-08-31: NOT USABLE with end_image_url — fal rejects the combo
 *  (HTTP 422 "End Image Url is not supported with Multi Prompt"). Kept for
 *  the record; the conveyor uses single prompt + END anchor + QC re-roll.
 *
 *  Multi-shot variant (fal `multi_prompt`): the choreography becomes
 *  STRUCTURE, not a suggestion — shot 1 has no line, so speech physically
 *  cannot start before the turn; shot 2 owns the line. Durations are exact
 *  (2s + 3s = the 5s video). Kling v3 per-shot prompts; shot_type stays
 *  the default "customize". Beat wording reuses the rolled-back fcfd632
 *  recipe verbatim per shot (user decision 2026-08-31). */
export interface VideoShot {
  prompt: string;
  duration: string;
}

export function videoShots(line: string, subject?: HookVariant['subject']): VideoShot[] {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    {
      prompt: [
        'Handheld front-camera selfie at home.',
        `${subj.S} looks ahead in surprise, frozen, holding the reaction, hand on ${subj.poss} chest.`,
        'Subtle realistic motion, stable identity and background.',
      ].join(' '),
      duration: '2',
    },
    {
      prompt: [
        `${subj.S} turns ${subj.poss} face to the camera, brings ${subj.poss} open palm to ${subj.poss} cheek, and says: "${line}"`,
        'Subtle realistic motion, stable identity and background.',
      ].join(' '),
      duration: '3',
    },
  ];
}

/** H3-native dialogue format from MiniMax' own docs example (2026-08-31):
 *  the line goes in <d>[English] ... </d> tags, the VOCAL TONE is directed
 *  immediately before it, during-speech acting follows, and an
 *  overall_soundscape paragraph closes it. Aimed at the flat-intonation
 *  problem (H3 native voice measured LRA 1.3-1.6 LU vs Kling 2.6 LU). */
function h3DialogueTagsVideoPrompt(line: string, subject?: HookVariant['subject']): string {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    'Handheld front-camera selfie at home, casual UGC close-up. A static shot.',
    `From 00:00.000 to 00:02.000 ${subj.s} looks ahead in surprise, frozen, holding the reaction, hand on ${subj.poss} chest, in complete silence.`,
    `At 00:02.000 ${subj.s} turns ${subj.poss} face to the camera, ${subj.poss} eyes going wide, and brings ${subj.poss} open palm to ${subj.poss} cheek.`,
    `At 00:02.500 ${subj.poss} lips part, ${subj.s} gasps sharply and speaks with a high, breathless voice, loud with shock and disbelief: <d>[English] ${line}</d>`,
    `As ${subj.s} speaks, ${subj.poss} eyebrows shoot up and ${subj.poss} eyes stay wide with astonishment, ${subj.poss} lips syncing perfectly to the dialogue.`,
    `By 00:05.000 ${subj.s} settles into a slight amazed smile, still looking into the lens.`,
    '',
    `overall_soundscape: quiet indoor room tone; the primary sound is the close-mic recording of ${subj.poss} voice with a sharp intake of breath before ${subj.s} speaks.`,
    '',
    'non_diegetic_music: N/A',
  ].join(' ');
}

/** h3-t2 + RAPID PACE: H3 has no speed parameter in the API (checked
 *  2026-08-31: prompt/duration/resolution/seed/safety/sync/expansion only),
 *  so pace is directed in the vocal-tone description. */
function h3RapidVideoPrompt(line: string, subject?: HookVariant['subject']): string {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    'Handheld front-camera selfie at home, casual UGC close-up. A static shot.',
    `From 00:00.000 to 00:02.000 ${subj.s} looks ahead in surprise, frozen, holding the reaction, hand on ${subj.poss} chest, in complete silence.`,
    `At 00:02.000 ${subj.s} turns ${subj.poss} face to the camera, ${subj.poss} eyes going wide, and brings ${subj.poss} open palm to ${subj.poss} cheek.`,
    `At 00:02.500 ${subj.poss} lips part, ${subj.s} gasps sharply and rattles it off quickly, rapid-fire, in a high breathless voice loud with shock and disbelief: <d>[English] ${line}</d>`,
    `As ${subj.s} speaks, ${subj.poss} eyebrows shoot up and ${subj.poss} eyes stay wide with astonishment, ${subj.poss} lips syncing perfectly to the dialogue.`,
    `By 00:05.000 ${subj.s} settles into a slight amazed smile, still looking into the lens.`,
    '',
    `overall_soundscape: quiet indoor room tone; the primary sound is the close-mic recording of ${subj.poss} voice with a sharp intake of breath before ${subj.s} speaks.`,
    '',
    'non_diegetic_music: N/A',
  ].join(' ');
}

/** h3-t3 + NO MID-LINE PAUSE: take9 showed the "…" in the batch line is
 *  read as a 0.87s hole mid-phrase ("giiirl… [pause] what is that?").
 *  Line punctuation changed in the batch ("giiirl, what is that?") and the
 *  delivery demands one continuous phrase. */
function h3NoPauseVideoPrompt(line: string, subject?: HookVariant['subject']): string {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    'Handheld front-camera selfie at home, casual UGC close-up. A static shot.',
    `From 00:00.000 to 00:02.000 ${subj.s} looks ahead in surprise, frozen, holding the reaction, hand on ${subj.poss} chest, in complete silence.`,
    `At 00:02.000 ${subj.s} turns ${subj.poss} face to the camera, ${subj.poss} eyes going wide, and brings ${subj.poss} open palm to ${subj.poss} cheek.`,
    `At 00:02.500 ${subj.poss} lips part, ${subj.s} gasps sharply and rattles it off as one continuous rapid phrase without any pause, in a high breathless voice loud with shock and disbelief: <d>[English] ${line}</d>`,
    `As ${subj.s} speaks, ${subj.poss} eyebrows shoot up and ${subj.poss} eyes stay wide with astonishment, ${subj.poss} lips syncing perfectly to the dialogue.`,
    `By 00:05.000 ${subj.s} settles into a slight amazed smile, still looking into the lens.`,
    '',
    `overall_soundscape: quiet indoor room tone; the primary sound is the close-mic recording of ${subj.poss} voice with a sharp intake of breath before ${subj.s} speaks.`,
    '',
    'non_diegetic_music: N/A',
  ].join(' ');
}

/** Prompt registry: every video prompt version lives here under an explicit
 *  id — never edited in place, only superseded by a NEW version (user
 *  decision 2026-08-31: prompts are versioned like takes; the v3→fcfd632
 *  overwrite saga must not repeat). `active` is what the conveyor uses;
 *  the exact rendered prompt is saved to take<N>/prompt.txt per take. */
export interface VideoPromptVersion {
  /** One-line changelog: what changed, which take proved it. */
  note: string;
  build: (line: string, subject?: HookVariant['subject']) => string;
}

export const VIDEO_PROMPTS: Record<
  'kling' | 'h3max',
  { active: string; versions: Record<string, VideoPromptVersion> }
> = {
  kling: {
    active: 'fcfd632',
    versions: {
      fcfd632: {
        note: '2026-08-28 morning recipe; re-activated 2026-08-31 (take4 pass: speech 2.56s, text ok)',
        build: fcfd632VideoPrompt,
      },
      'v3-frozen-stare': {
        note: 'ARCHIVED: frozen-stare v3; take1 defect — speech before the turn',
        build: v3FrozenStareVideoPrompt,
      },
    },
  },
  h3max: {
    active: 'h3-t4-no-pause',
    versions: {
      'h3-t0': {
        note: 'timecoded beats, neutral delivery (take5: speech 1.83s tight; take6: 2.40s on timecode, but flat intonation)',
        build: h3TimestampedVideoPrompt,
      },
      'h3-t1-excited': {
        note: '+ delivery direction "blurts out in genuine shock, voice high and excited" (take7 — still flat, LRA 1.3 LU)',
        build: h3ExcitedVideoPrompt,
      },
      'h3-t2-dialogue-tags': {
        note: 'H3-native format: <d>[English]</d> tags, vocal tone + during-speech acting + soundscape (take8 — user accepted, asked for faster pace)',
        build: h3DialogueTagsVideoPrompt,
      },
      'h3-t3-rapid': {
        note: 't2 + rapid-fire pace direction (take9 — words faster but 0.87s mid-line pause from the "…" in the line)',
        build: h3RapidVideoPrompt,
      },
      'h3-t4-no-pause': {
        note: 't3 + "one continuous rapid phrase without any pause"; batch line loses the "…" (take10)',
        build: h3NoPauseVideoPrompt,
      },
    },
  },
};

/** Back-compat wrappers: resolve the ACTIVE version for each model. */
export function videoPrompt(line: string, subject?: HookVariant['subject']): string {
  const reg = VIDEO_PROMPTS.kling;
  return reg.versions[reg.active]!.build(line, subject);
}

export function videoPromptH3(line: string, subject?: HookVariant['subject']): string {
  const reg = VIDEO_PROMPTS.h3max;
  return reg.versions[reg.active]!.build(line, subject);
}
