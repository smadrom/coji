# Hook conveyor — batch pipeline (2026-08-28, rev 2)

> **Rev 3 (2026-08-31):** QC gate after video (speech timing + transcript vs
> line) with auto re-roll into take<N>/, cfg_scale 0.8, videoPrompt rolled
> back to the fcfd632 wording, multi_prompt proven incompatible with
> end_image_url. Details: `2026-08-31-hook-conveyor-qc-gate.md`.
> The pipeline shape below is otherwise unchanged; "no gates" now means
> no HUMAN gates — QC is a machine check, not a review step.

The 2026-08-27 one-off scripts (contact-sheet pair → Kling video → re-voice)
turned into a resumable batch conveyor. One batch JSON in, one `final.mp4`
per variant out — **fully automatic, no human gates**. Rev 2 (same day, user
decisions): 720p chosen at the model, ElevenLabs STS re-voice instead of
lipsync, voice is a batch field.

Spec: `docs/superpowers/specs/2026-08-28-hook-conveyor-design.md`
Plan: `docs/superpowers/plans/2026-08-28-hook-conveyor.md`

## Pipeline shape

```
hooks-batch.json ──► frames (Gemini 3 contact sheet, 1 paid call, raw saved FIRST)
                         │  crop → START/END PNGs + frames-manifest.json
                         ▼
                    video (Kling v3 STANDARD i2v — 720x1280 native, audio on, 5s, $0.63)
                         ▼
                    revoice (ElevenLabs STS: timbre → variant voice,
                             original timing kept, mux with -c:v copy, ~$0.01)
                         ▼
                    output/hooks/<id>/final.mp4  (720x1280)
```

## Module map — `apps/api/src/scripts/hook-conveyor/`

- `util.ts` — shared helpers: env chain, sha256, fal queue request/poll, safe diagnostics.
- `batch.ts` — batch parsing + validation (`HookVariant`: `id`, `persona`, `background`, `line`, optional `voice`).
- `prompts.ts` — fixed prompt blocks verbatim from the 2026-08-27 winning runs; merges only the persona/background/line slots. Do not reword the fixed blocks.
- `state.ts` — per-variant `state.json`; single source of truth, makes the orchestrator idempotent. No gate stage.
- `stages/frames.ts` — one paid Gemini 3 call → deterministic crop → START/END + `frames-manifest.json`. `fromRaw`/`onRawWritten` make crop-crash recovery free.
- `stages/video.ts` — Kling v3 **Standard** i2v (`fal-ai/kling-video/v3/standard/image-to-video`), 720p native from the 720×1280 START frame, 5s × $0.126 = $0.63.
- `stages/revoice.ts` — ElevenLabs STS (`eleven_multilingual_sts_v2`): extract native track → convert timbre → mux back. No lipsync, no onset measurement.
- `stages/lipsync.ts` — historical, only for the one-off `revoice-h01v01-hook.ts` CLI.
- `run-hook-batch.ts` — orchestrator: batch loop, spend guard, stage dispatch.

The three 2026-08-27 one-off scripts keep working as thin CLIs over these stages.

## Variant contract

Per variant: `persona`, `background`, `line`, optional `subject` (`woman` |
`man`, default `woman` — drives pronouns across all fixed prompt blocks),
optional `voice` (any ElevenLabs voice_id; Matilda `XrExE9yKIg1WjnnlVkGX` is
the default). Everything else is fixed. `line` ≤ 120 chars. Ids unique
case-insensitively (Windows dir names).

## Commands (run from repo root)

```bash
# dry-run: quotes the batch, zero paid calls
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --dry-run

# run with a hard budget
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --max-spend 10
```

A plain re-run of the same command resumes everything — `state.json` is the
source of truth and completed stages are never repaid. Failed variants are
listed in the final summary; fix the cause and re-run.

## Costs

**~$0.78 per variant** = frames $0.14 + video $0.63 + STS ~$0.01.
`--dry-run` prints `quotedPerVariantUsd` / `quotedTotalUsd`; actual spend is
tracked in `state.spendUsd`. `--max-spend` counts already-spent money from
existing states.

## Lessons baked in (from the failed first run, 2026-08-28)

- **720p comes from the model, never from a post-scale.** Kling v3 Pro
  renders 1080; the conveyor uses Standard, which renders 720×1280 natively.
- **STS, not lipsync.** The TTS+adelay+lipsync chain needs the video's
  speech onset, and silencedetect's "first silence_end" catches breaths
  (0.66s) instead of speech (3.8s) — the first conveyor run played the line
  twice. STS keeps the Kling native timing, so there is nothing to measure.
- **No gates.** Full auto was an explicit user decision after the
  gate-per-variant flow proved to be babysitting.
- **Held-gaze choreography (user-directed).** During the surprise beat the
  head stays put — gaze off into the distance, emotion on the face, hand on
  the chest; the whole-head turn to camera is a separate beat right before
  the line. Without it, Kling wanders the head into a profile turn mid-beat
  (seen on the first 720p run; fixed in the second, H03V01).
