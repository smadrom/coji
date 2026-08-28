# Hook conveyor — batch production of 3–5s Kling hooks (design, 2026-08-28)

Status: implemented and verified on a live paid run (H02V01, 2026-08-28).
Revision 2 (same day, user decisions): 720p chosen AT THE MODEL (Kling
standard, never post-scaled), re-voice via ElevenLabs STS (no lipsync pass,
no onset measurement), no human gates, voice is a batch field.

Builds on the 2026-08-27 results: the contact-sheet pair pipeline
(`docs/session-notes/2026-08-27-contact-sheet-pair-playbook.md`) and the
Kling v3 recipe (`docs/session-notes/2026-08-27-kling-video-generation-lessons.md`).

## Goal

Mass-produce hook videos (selfie, ~2s held surprise, turn, palm to cheek,
spoken line) from a batch file of variants — fully automatic, robust to the
natural timing variance of Kling generations, without per-variant babysitting.

## What varies per variant (user decision, 2026-08-28)

- `persona` — the woman's changeable attributes in the prompt (hair, eyes, etc.)
- `background` — the scene/setting
- `line` — the spoken line, verbatim
- `voice` — optional ElevenLabs voice_id for the STS re-voice; Matilda
  (`XrExE9yKIg1WjnnlVkGX`) is only the default

Everything else is fixed: pose, emotion choreography, purity blocks, camera
framing, the prompt recipe.

## Input: batch file

One JSON file, e.g. `hooks-batch.json` (JSON, not YAML — the project has no
YAML parser and Bun reads JSON natively; zero new dependencies):

```json
[
  {
    "id": "H02V01",
    "persona": "long dark curly hair, green eyes",
    "background": "cozy kitchen, morning light",
    "line": "giiirl… what is that?",
    "voice": "XrExE9yKIg1WjnnlVkGX"
  }
]
```

`id` must be unique (case-insensitive — ids become directory names on
Windows) and matches `/^[A-Za-z0-9._-]+$/`. `line` is capped at 120 chars.
`voice` is optional.

## Pipeline stages (per variant, fully automatic)

1. **frames** — contact-sheet pair via Gemini 3 Pro Image (OpenRouter),
   parameterized with `persona` + `background`. Raw is written before any
   post-processing (and its path persisted via `onRawWritten` immediately);
   fail-loud crop. ~$0.14.
2. **video** — Kling v3 **Standard** i2v, `duration: "5"`,
   `generate_audio: true`, prompt = fixed choreography beats + `line`
   verbatim. Standard renders **720×1280 natively** from the 720×1280 START
   frame — the delivery resolution is chosen at the model, never post-scaled
   (user requirement 2026-08-28: photos may be HD, video is 720 only).
   ~$0.63 (5s × $0.126).
3. **revoice** — ElevenLabs **Speech-to-Speech**: extract the Kling native
   track, convert its timbre to the variant's voice
   (`eleven_multilingual_sts_v2`), mux back onto the video with the video
   stream copied untouched. STS preserves the original timing/prosody — the
   mouth was animated to that exact performance, so sync survives with **no
   lipsync pass, no onset measurement, no per-line fitting**. This is what
   makes the conveyor text-agnostic. ~$0.01.
4. Output: `output/hooks/<id>/final.mp4` + `state.json` (audit: stage, paid
   requestIds, spend).

## State and resume

Per-variant `output/hooks/<id>/state.json`: current stage, `requestId` of
every submitted paid fal call (persisted BEFORE polling), accumulated spend.
The orchestrator is idempotent: a re-run resumes from the last incomplete
stage and never pays twice for a completed step. A failed stage marks the
variant `failed` with the error; the batch continues with the remaining
variants, and a later re-run picks the failed variant up at the same stage.
If the frames crop crashed after the paid call, the retry re-crops the saved
raw for free.

## Cost guard

- `--max-spend <usd>` — stop before a paid stage that would exceed the limit
  (already-spent money from existing states counts).
- `--dry-run` — print the plan and cost estimate with zero paid calls.
- Reference cost: **~$0.78 per variant** ($0.14 frames + $0.63 video + ~$0.01 STS).

## Code structure

- `apps/api/src/scripts/hook-conveyor/`: `run-hook-batch.ts` (orchestrator
  CLI), `batch.ts` (parser/validation), `prompts.ts` (fixed blocks + variant
  slots), `state.ts` (state machine), `util.ts` (fal/env/diagnostics),
  `stages/frames.ts`, `stages/video.ts`, `stages/revoice.ts` (STS),
  `stages/lipsync.ts` (historical — used only by the one-off
  `revoice-h01v01-hook.ts` CLI).
- The three 2026-08-27 one-off scripts keep their CLI behavior, delegating
  to the stage functions.

## Error handling

Fail-loud everywhere: crop throws on blank canvas/margins >25%/non-portrait;
arg parsing throws on missing flag values (a trailing `--max-spend` must
never silently uncap); STS and ffmpeg failures throw with the upstream
message; a crashed paid stage keeps its raw and `requestId` so recovery is
free.

## Testing

- Unit tests: batch parsing (including case-insensitive id collision),
  prompt merge (fixed blocks byte-identical, `$`-safe replacement), state
  machine transitions, util helpers. 28 tests,
  `bun test apps/api/src/scripts/hook-conveyor/`.
- Synthetic-bitmap crop tests (8) keep covering the crop module.
- Live verified: H02V01 full run on 2026-08-28 — 720×1280, single voice,
  correct choreography.

## Explicitly out of scope (YAGNI)

- No UI, no database queue.
- No human quality gates in the conveyor (user decision 2026-08-28).
- No lipsync pass, no TTS layout/onset logic (replaced by STS).
- No parallel video generation.
