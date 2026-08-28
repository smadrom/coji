# Hook conveyor — batch pipeline (2026-08-28)

The 2026-08-27 one-off scripts (contact-sheet pair → Kling video → Matilda
re-voice) turned into a resumable batch conveyor. One batch JSON in, one
`final.mp4` per accepted variant out, with a human gate between frames and
video so no animation money is spent on bad frames. Landed on `main`
(2026-08-28).

Spec: `docs/superpowers/specs/2026-08-28-hook-conveyor-design.md`
Plan: `docs/superpowers/plans/2026-08-28-hook-conveyor.md`

## Pipeline shape

```
hooks-batch.json ──► frames (Gemini 3 contact sheet, 1 paid call, raw saved FIRST)
                         │  crop → START/END PNGs + review collage + frames-manifest.json
                         ▼
                    HUMAN GATE (--accept / --reject, recorded in state.json)
                         ▼
                    video (Kling v3 Pro i2v, native audio, 5s, $0.84)
                         ▼
                    revoice = revoice-audio (ElevenLabs Matilda TTS, onset-aligned)
                            + lipsync (Kling LipSync audio-to-video, $0.014)
                         ▼
                    output/hooks/<id>/final.mp4
```

## Module map — `apps/api/src/scripts/hook-conveyor/`

- `util.ts` — shared helpers copied verbatim from the one-offs: env chain, sha256, fal queue request/poll, safe diagnostics.
- `batch.ts` — batch file parsing + validation (`HookVariant`, line cap `MAX_LINE_CHARS = 120`).
- `prompts.ts` — fixed prompt blocks verbatim from the 2026-08-27 winning runs; merges only the persona/background/line slots. Do not reword the fixed blocks.
- `state.ts` — per-variant `state.json` (stage, requestIds, spend, gate verdict); single source of truth, makes the orchestrator idempotent.
- `stages/frames.ts` — one paid Gemini 3 contact-sheet call → deterministic crop → START/END PNGs + review collage + `frames-manifest.json`. `fromRaw` re-crops an existing raw for free.
- `stages/video.ts` — Kling v3 Pro i2v with native audio (model speaks the line), 5s × $0.168 = $0.84.
- `stages/revoice-audio.ts` — measures speech onset (silencedetect), TTS the line with Matilda voice `XrExE9yKIg1WjnnlVkGX`, adelay to onset + trim. Silence insert only — never time-stretch.
- `stages/lipsync.ts` — fal Kling LipSync audio-to-video ($0.014/5s), re-voices to the Matilda track.
- `run-hook-batch.ts` — orchestrator: batch loop, spend guard, gate CLI, stage dispatch.
- Tests: `batch.test.ts`, `prompts.test.ts`, `state.test.ts`, `util.test.ts`, `stages/revoice-audio.test.ts`.
- `hooks-batch.example.json` (repo root) — two-variant sample batch.

The three 2026-08-27 one-off scripts now delegate to these stages (behavior unchanged, thin CLIs).

## Variant contract

Only three fields vary per variant — `persona`, `background`, `line`.
Everything else is fixed: pose, choreography, output-purity block, video
motion prompt, and the Matilda voice (`XrExE9yKIg1WjnnlVkGX`, stability 0.5 /
similarity 0.75 / speaker boost on). `line` must fit ~2s of speech (≤120
chars) into the 5s video after the held-surprise beat.

## Commands

All commands run **from the repo root** (`--batch` resolves against the CWD,
and the batch files live at the root).

```bash
# dry-run: quotes the batch, zero paid calls
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --dry-run

# run with a hard budget (stops before a stage whose quote would exceed it)
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --max-spend 10

# human gate: after eyeballing the review collage printed in pendingGates
#   output/hooks/<id>/review_START-left_END-right_1440x1280.png
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --accept H02V01 --note "frames ok"
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --reject H02V01 --note "eye drift"
```

The dry-run output includes an `outputRoot` field — sanity-check it ends in
`output/hooks` at the **repo root** (if it shows `apps/output/hooks`, the
orchestrator's ROOT resolution regressed and outputs/env would land in the
wrong tree).

Accepted variants proceed to video on the next run invocation; rejected ones
stop at the gate. A plain re-run of the same command resumes everything —
`state.json` is the source of truth and completed stages are never repaid.

## Resume guarantees

- `requestIds` for video and lipsync are persisted to `state.json` **before**
  polling starts, so a crash mid-poll resumes the same fal request instead of
  paying for a new one.
- `artifacts.framesRaw` is written before any post-processing; if the crop
  crashed, the next run re-crops the existing raw for free (no API call).
- Failures are recorded as `state.failed {stage, message}` and the batch moves
  to the next variant; fix and re-run to resume.

## Costs

Quoted per variant: **~$1.00** = frames $0.14 + video $0.84 + lipsync $0.014
(+ ElevenLabs TTS cents). `--dry-run` prints `quotedPerVariantUsd` /
`quotedTotalUsd`; actual spend is tracked in `state.spendUsd` and reported as
`batchSpendUsd`. `--max-spend` counts already-spent money from existing
states, not just the current invocation.

## Deviations from the 2026-08-27 one-offs

- **Batch format is JSON, not the spec's YAML** — the project has no YAML
  parser and Bun reads JSON natively; zero new dependencies.
- New runs write **`frames-manifest.json`** (renamed stage manifest).
- Final artifact is **`output/hooks/<id>/final.mp4`** (the spec's separate
  assemble stage folded into revoice as a single rename).
- S3 keys for intermediate uploads live under **`hook-conveyor/<id>/`**.

## First paid run

Single-variant batch, hard cap, accept only after looking at the collage:

```bash
# batch file with ONE variant
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --dry-run   # expect quotedTotalUsd ≈ 1.0
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --max-spend 1.2
# eyeball output/hooks/<id>/review_START-left_END-right_1440x1280.png, then:
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --accept <id>
bun run apps/api/src/scripts/hook-conveyor/run-hook-batch.ts --batch hooks-batch.json --max-spend 1.2
# expect output/hooks/<id>/final.mp4 and batchSpendUsd ≈ 1.0
```
