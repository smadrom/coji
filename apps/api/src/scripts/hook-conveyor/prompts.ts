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
  const purity =
    subj.noun === 'woman'
      ? PURITY_BLOCK
      : PURITY_BLOCK.replace("the woman's", () => `the ${subj.noun}'s`);
  return `${scene}\n\n${purity}`;
}

/** Choreography (user-directed 2026-08-28): the surprise beat is a FROZEN
 *  stare at one off-camera point — eyes wide and still (no darting), with a
 *  slight lean-in for physical engagement (no theatrical squint). The
 *  whole-head turn to camera is a separate beat; the speaking gesture is a
 *  loose hand at chest level, never pressed to the face. */
export function videoPrompt(line: string, subject?: HookVariant['subject']): string {
  const subj = SUBJECTS[subject ?? 'woman'];
  return [
    'Handheld front-camera selfie at home.',
    `${subj.S} stares at one point off to the side in surprise — eyes wide and still, emotion playing on ${subj.poss} face, hand pressed to ${subj.poss} chest. ${subj.S} leans in slightly toward it, eyes still locked on the same point.`,
    `Then ${subj.s} turns ${subj.poss} whole head to the camera, raises one hand loosely at chest level, and says: "${line}"`,
    'Subtle realistic motion, stable identity and background.',
  ].join(' ');
}
