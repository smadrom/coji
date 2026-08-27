# Contact-sheet START/END pair — crop- and animation-ready generation

Date: 2026-08-27
Status: approved by user (design stage)

## Goal

Improve the one-off contact-sheet generator so its output is directly usable
downstream: after one paid Gemini 3 image call the script delivers two clean
9:16 frames (`START`, `END`) at 720×1280 PNG, ready to feed into fal Kling
animation (same contract as the normalized frames in
`apps/api/src/scripts/generate-h01v01-pair-gemini3-user-refs.ts` and consumed
by `apps/api/src/scripts/continue-h01v01-video.ts`).

## Problems observed in v1

v1 (`apps/api/src/scripts/generate-contact-sheet-gemini3.ts`, run
`output/contact-sheet-gemini3-20260827-083312/`) sent the user's prompt
verbatim to `google/gemini-3-pro-image` at `aspect_ratio: 1:1`, 2K. Result:

- 1:1 canvas with beige outer margins (prompt demanded 9:8 full-bleed panels;
  the endpoint has no 9:8 enum value — supported: 1:1, 2:3, 3:2, 3:4, 4:3,
  4:5, 5:4, 9:16, 16:9, 21:9).
- Rendered text labels "START" / "END" under the panels.
- Panels did not reach the top/bottom edges.

All three break naive 50/50 cropping and would leak garbage into animation.

## Approved approach (A)

Single contact-sheet call (best identity/room consistency, ~$0.14) + prompt v2
purity block + deterministic smart crop. Rejected: B (vision QC gate with
auto-retry — deferrable, can be added later as a flag) and C (prompt-only,
fragile).

## Design

### 1. Prompt v2

The scene prompt's RIGHT / END line pins identity explicitly ("identical face,
hairstyle and eye color (same iris shade in both frames)") and, per H01V01
context (surprise → sincere curiosity hook), replaces the original peace/V
sign with a flat-palm cheek gesture: "the open palm of one hand pressed flat
against her cheek and jawline with fingers held together pointing up along the
cheek, mouth fully visible. No peace sign, no V sign, no spread fingers, no
waving." Otherwise the original user prompt stays untouched. A purity block is
appended:

```
CRITICAL OUTPUT PURITY (for frame extraction):
- The two photographs fill the entire canvas edge-to-edge: no outer margins,
  borders, frames, matte, background canvas, or colored edges anywhere.
- Absolutely no text, letters, words, captions, labels, watermarks, or UI
  elements anywhere in the image.
- The two panels touch each other directly at the vertical center; at most a
  thin 2px neutral divider line, no gap.
- Each panel is a complete uncropped 9:16 frame: photo content reaches the
  exact top and bottom edges of the canvas.
- Identity lock: the woman's eye color, iris shade, face shape and hairstyle
  must be pixel-consistent between the two panels.
```

### 2. Smart crop (Jimp, deterministic)

- **Border detection:** a row/column counts as margin when its pixels are
  near-uniform and close to the corner color, with tolerance for sparse dark
  specks (catches a text band like "START"/"END" if the model still draws
  one). Trim all four sides.
- **Split:** near the horizontal center, find a narrow near-uniform vertical
  band (divider/gap) and cut there; fall back to exactly 50%.
- **Per half:** verify the panel is tall (≈9:16 within tolerance), then center
  cover-crop to exactly 9:16, then resize to 720×1280 PNG (no anamorphic
  distortion).
- **Fail loudly:** if detection yields garbage (panel not portrait, margins
  >25% of canvas), the script exits non-zero with diagnostics instead of
  emitting bad frames.

### 3. Script and artifacts

- New file: `apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts`.
  v1 script stays untouched as an archive.
- Run: `bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts`
  (one paid call). Preflight, zero paid calls:
  `CONTACT_SHEET_DRY_RUN=true bun apps/api/src/scripts/generate-contact-sheet-pair-gemini3.ts`
- Output dir `output/contact-sheet-pair-gemini3-<timestamp>/`:
  - raw contact-sheet image
  - `START_720x1280.png`, `END_720x1280.png`
  - review collage (START left, END right)
  - `openrouter-response.json`
  - `manifest.json`: prompt verbatim, detected crop boxes, request contract,
    exact cost from `usage.cost`
- Request: `google/gemini-3-pro-image` via OpenRouter images endpoint,
  `provider.only = ['google-ai-studio/global']`, `n: 1`, `resolution: '2K'`,
  `aspect_ratio: '1:1'` (closest supported; layout driven by prompt).

## Out of scope

- Sending frames to Kling / any video generation.
- Vision-based QC gate and auto-retry (approach B; possible later flag).
- Changes to the shared pipeline (`apps/api/src/modules`, providers).
