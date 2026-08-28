# Hook conveyor — batch production of 3–5s Kling hooks (design, 2026-08-28)

Status: approved by user (2026-08-28), ready for implementation plan.
Builds directly on the 2026-08-27 results: the contact-sheet pair pipeline
(`docs/session-notes/2026-08-27-contact-sheet-pair-playbook.md`) and the
Kling v3 + re-voice recipe (`docs/session-notes/2026-08-27-kling-video-generation-lessons.md`).

## Goal

Mass-produce hook videos of the H01V01 shape (selfie, ~2s held surprise,
turn, palm to cheek, spoken line, Matilda voice) from a batch file of
variants, with one human quality gate per variant and full cost control.

## What varies per variant (user decision, 2026-08-28)

- `persona` — the woman's changeable attributes in the prompt (hair, eyes, etc.)
- `background` — the scene/setting
- `line` — the spoken line, verbatim

Everything else is fixed: pose, emotion choreography, purity blocks,
camera framing, the Matilda voice (re-voice step is always required).

## Input: batch file

One YAML file, e.g. `hooks-batch.yaml`:

```yaml
- id: H02V01
  persona: "long dark curly hair, green eyes"
  background: "cozy kitchen, morning light"
  line: "giiirl… what is that?"
```

`id` must be unique within the batch and becomes the output directory name.
Fixed prompt blocks (layout, purity, identity lock, choreography beat list)
live as constants in code and are merged with the variable fields at run time.

## Pipeline stages (per variant, in order)

1. **frames** — existing contact-sheet pair pipeline (Gemini 3 Pro Image via
   OpenRouter), parameterized with `persona` + `background`. Raw is written
   before any post-processing; fail-loud crop unchanged. ~$0.14.
2. **gate** — orchestrator pauses the variant as `PENDING_GATE`. The user
   reviews the START/END collage and marks `accepted: true` (or `rejected`
   with a note) in the variant's state file. No video money is spent without
   an explicit accept.
3. **video** — Kling v3 Pro i2v, `duration: "5"`, `generate_audio: true`,
   prompt = fixed choreography beats + `line` verbatim (lowercase English
   speech per fal convention). ~$0.84.
4. **revoice** — ElevenLabs TTS of `line` with the locked Matilda voice →
   `silencedetect` on the video → `adelay` to the measured speech onset →
   `fal-ai/kling-video/lipsync/audio-to-video`. ~$0.02.
5. **assemble** — final artifact in `output/hooks/<id>/` plus a manifest:
   prompts verbatim, request contract, crop diagnostics, sha256 of every
   artifact, exact `usage.cost` per paid call.

## State and resume

Per-variant `output/hooks/<id>/state.json`: current stage, `requestId` of
every submitted paid call, accumulated spend, gate verdict. The orchestrator
is idempotent: a re-run resumes from the last incomplete stage and never
pays twice for a completed step (same resume-manifest principle that saved
two paid runs on 2026-08-27). A failed stage marks the variant `failed`
with the error; the batch continues with the remaining variants, and a
later re-run picks the failed variant up at the same stage.

## Cost guard

- `--max-spend <usd>` — abort the batch when cumulative spend would exceed
  the limit.
- `--dry-run` — print the execution plan and cost estimate with zero paid
  calls.
- Reference cost: **~$1.00 per variant** full cycle
  ($0.14 frames + $0.84 video + ~$0.02 revoice/TTS).
- Spend rule from 2026-08-27 stays in force: do not economize on the video
  model (v3 Pro); economize only on technical passes.

## Code structure

- New module `apps/api/src/scripts/hook-conveyor/`: orchestrator
  (`run-hook-batch.ts`), batch parser + validation, state machine,
  prompt assembly (fixed blocks + variant fields).
- The three existing scripts (`generate-contact-sheet-pair-gemini3.ts`,
  the Kling v3 probe/animate script, `revoice-h01v01-hook.ts`) are refactored
  into importable parameterized functions. Their current CLI entry points
  keep working unchanged — old runs and playbooks are not broken.
- Output layout: `output/hooks/<id>/{raw,crops,video,audio,final,state.json,manifest.json}`.

## Error handling

Fail-loud everywhere, as established: the crop throws on blank canvas,
margins >25%, or non-portrait panels; a crashed paid stage keeps its raw
and `requestId` so recovery is free. The gate is human-only: AI inspection
may be recorded in the manifest as `inspected: true`, but `accepted` is set
only from the user's verdict.

## Testing

- Unit tests: batch parsing/validation (missing fields, duplicate ids),
  prompt merge (fixed blocks intact, variant fields land in the right slots),
  state machine transitions (including resume and failed-retry paths).
- The existing synthetic-bitmap crop tests (8 tests) keep covering the crop
  module unchanged.
- End-to-end: `--dry-run` on a sample batch, then a one-variant paid smoke
  run as the acceptance check.

## Explicitly out of scope (YAGNI)

- No UI, no database queue, no web interface for the gate.
- No auto-accept of frames by AI inspection.
- No parallel video generation (fal queue polling of several variants at
  once) — add later only if batch sizes demand it.
- No changes to the fixed choreography, purity blocks, or the Matilda voice.
