# Contact-sheet START/END pair — playbook that worked (2026-08-27)

How the `generate-contact-sheet-pair-gemini3.ts` pipeline was built and why each
piece exists. Written so another agent can reproduce the result without
re-discovering the six failure modes below. Final accepted run:
`output/contact-sheet-pair-gemini3-run-20260827-110429/` ($0.1395, one paid call).

Spec: `docs/superpowers/specs/2026-08-27-contact-sheet-pair-crop-ready-design.md`
Plan: `docs/superpowers/plans/2026-08-27-contact-sheet-pair-crop-ready.md`

## The shape that works

One paid image call → deterministic post-processing → human visual gate.
No paid retries for things code can fix; no code changes for things only the
prompt can fix. Each failure below was fixed on exactly one side of that line.

```
prompt v3 ──► gemini-3-pro-image (OpenRouter, 1 call) ──► raw saved FIRST
                                                             │
                        fail-loud crop module ◄──────────────┘
                        (border trim → divider detect → cover-crop → 720x1280)
                                                             │
                        START/END PNG + review collage + manifest
                                                             │
                                                   human visual gate
```

## The six failure modes and their fixes

1. **API has no 9:8 aspect ratio.** The OpenRouter images endpoint for
   `google/gemini-3-pro-image` supports only
   `1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9`. Check capabilities
   *before* the paid call (`GET /api/v1/images/models/<model>/endpoints`).
   We send `1:1` and let the prompt drive the 9:8 layout.
2. **Model adds matte borders and START/END text labels** (v1 result). Prompt
   fix: an appended `CRITICAL OUTPUT PURITY` block — full-bleed panels, no
   text/letters/labels, panels touch at center, content reaches the exact
   top/bottom edges. The crop module also tolerates it (sparse-speckle rows
   count as margin).
3. **Anamorphic stretch.** On a 1:1 canvas the model draws 1:2 panels
   (1024×2048); naive resize to 720×1280 (9:16) distorts ~12%. Fix:
   `coverCropBox` center-crops to the exact target aspect *before* resize
   (1024×2048 → 1024×1820 → 720×1280, residual distortion <0.03%).
4. **Identity drift (eye color).** Same face, different iris shade between
   panels. Prompt fix: identity lock in the END line + purity block
   ("identical face, hairstyle and eye color (same iris shade in both
   frames)"). Verify at full resolution, not on the downscaled preview.
5. **Black divider == background color.** Run 2 had black letterbox bars and a
   pure-black 10px divider; the content-run detector saw the divider as
   background and split the sheet into two halves → `margins too large (w
   50.2%)`. Fix: `longestContentRun` bridges non-content gaps ≤
   `max(8, round(len×0.01))` px; longer gaps still split (fail-loud intact).
6. **Gesture semantics.** The first END frame used a peace/V sign — plausible
   UGC, but wrong for the downstream H01V01 motion script (surprise →
   *sincere curiosity*, "Giiirl… what is that?"). Read the consumer's motion
   prompt before choosing the gesture; replaced with a flat palm on the
   cheek/jawline, fingers together, mouth fully visible for lip-sync.

## Nuances that made it cheap and safe

- **Raw is written before any post-processing.** When the crop crashed (run
  2), the $0.14 raw was already on disk — reprocessing cost $0.
- **`CONTACT_SHEET_FROM_RAW=<path>`** re-runs crop+manifest without any API
  call (no key required). Post-processing iterations are free.
- **Fail-loud beats garbage.** The crop throws on blank canvas, margins >25%,
  or non-portrait panels. A crashed run keeps the raw; a silent bad crop
  would have gone to Kling and cost real animation money.
- **The visual gate is human.** AI inspection (including full-res eye crops)
  is recorded in the manifest as `inspected: true`, but `accepted` is set
  only from the user's verdict. The user caught two defects AI inspection
  had accepted (eye color, distortion).
- **Synthetic bitmap tests reproduce real failures.** Seeded-noise Jimp
  images (matte + text band + divider; black letterbox + black divider) pin
  the exact production failures without touching the network. 8 tests,
  `bun test apps/api/src/scripts/contact-sheet-crop.test.ts`.
- **Subagent review caught a real bug the plan shipped with:** the planned
  row-fraction measurement over full canvas width made the margins test
  unreachable. Fixed by measuring rows within the detected column span —
  approved as a reviewed deviation, not a silent patch.
- **Manifest is the audit trail:** prompt verbatim, request contract, crop
  boxes + diagnostics, sha256 of every artifact, exact `usage.cost`.

## Reproduce

```bash
# preflight, zero cost
CONTACT_SHEET_DRY_RUN=true bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
# one paid call (~$0.14), then auto-crop + manifest
bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
# re-crop an existing raw after changing crop code (free)
CONTACT_SHEET_FROM_RAW=output/<run>/contact_sheet_raw.jpg bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts
# unit tests
bun test apps/api/src/scripts/contact-sheet-crop.test.ts
```

## If you change the scene

Keep the layout + purity blocks intact and edit only the scene middle
(person, actions). For the END gesture, check the downstream motion/animation
prompt first (hands must not cover the mouth for lip-sync models).
