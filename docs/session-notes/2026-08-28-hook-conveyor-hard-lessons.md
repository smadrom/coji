# Hook conveyor — hard lessons from the first day (2026-08-28)

Extracted after 5 paid video takes (H02V01 ×2, H03V01 ×3) and 4 image runs.
Every item below cost real money to learn — read before changing the pipeline.
Total experiment spend: ~$4.61. Working per-variant cost after lessons: **$0.78**.

## What broke, root cause, and the rule that fixes it

### 1. Resolution: 1080 instead of 720
- **Root cause:** my own 2026-08-27 note recorded "1080×1920 matches the H01
  delivery spec". It was wrong, and the conveyor inherited it (v3 Pro = 1080p).
- **Rule:** delivery resolution is chosen **at the model** (v3 Standard =
  720×1280 native), never by post-scaling. Verify with ffprobe on the FIRST
  run of any model change — a wrong resolution is invisible in tests and
  dry-runs.

### 2. Double voice ("girl" twice)
- **Root cause:** the lipsync approach needs the video's speech onset. The
  silencedetect "first silence_end" rule caught a 0.66s breath instead of the
  real speech at 3.8s, so the re-voice landed 3s early while the original
  speech moment (mouth motion) remained. Any measurement of generative timing
  is a fragile dependency: onset varies 3.0–3.8s between generations.
- **Rule:** **never build on measured generative timing.** ElevenLabs STS
  converts the timbre of the Kling native track keeping its exact timing —
  nothing to measure, no lipsync pass, works for any line. This is also what
  makes the conveyor text-agnostic.

### 3. Human gates
- **Root cause:** a per-variant visual gate sounded safe but made every
  variant a manual interaction — that's babysitting, not a conveyor.
- **Rule:** full auto. Quality is enforced structurally (fail-loud stages,
  budget caps, deterministic checks), not by a human in the loop. The user
  reviews outputs AFTER the batch, re-rolls defects via state reset.

### 4. Darting eyes
- **Root cause:** three self-inflicted causes. (a) "Peering at something
  specific" tells the model to actively inspect = saccades; (b) freezing the
  head while asking for "subtle realistic motion" dumps the whole motion
  budget into the eyes; (c) the START frame seeded an upward gaze.
- **Rule:** the surprise beat is a **frozen stare** ("eyes wide and still"),
  engagement comes from the body (slight lean-in), and the trajectory is
  clamped by `end_image_url`. Words that mean "actively looking at" (peering,
  studying, watching) produce scanning eyes — avoid them.

### 5. Over-acting (theatrical squint)
- **Root cause:** "squints a little" — the model plays any named expression
  at 150% intensity.
- **Rule:** name as few expressions as possible; each named expression is
  amplified. A lean-in is physical and safe; micro-expressions are not.

### 6. Mirrored / incoherent START–END pair
- **Root cause:** the photo prompt's "the smartphone naturally moves between
  frames" gave the image model license to change camera angle — up to
  flipping the scene. An incoherent pair is un-animatable: START→END must
  share one geometry.
- **Rule:** geometry lock in the photo prompt: same camera position and
  angle, background "identical and NOT mirrored", START gaze fixed to one
  side, END turns from that same side. Liveliness comes from the video model,
  not from frame-to-frame camera drift.

### 7. Layout relapse (white-bordered square panels)
- **Root cause:** the image model occasionally ignores the full-bleed purity
  block and returns bordered ~1:1 panels.
- **Rule:** the fail-loud crop catches it (margins >25% → throw). The raw is
  saved first, so a crop-code fix is free; a model relapse is a $0.14 re-roll.
  Never retry a paid image call for something code can fix; never patch code
  for something only a re-roll can fix.

## What held up (do not touch)

- **Fail-loud everywhere.** Every failure above except #1/#2 was caught before
  expensive stages ran. The crop refusing a bad sheet saved $0.63+ each time.
- **State machine + resume.** requestId persisted before polling; raw written
  before crop; a re-run never repays a completed step. Used ~6 times in one day.
- **Budget guard.** `--max-spend` doubles as a stage stop (run frames only,
  review, continue) without a dedicated pause feature.
- **STS re-voice.** One call, any voice_id, no timing logic at all.
- **`end_image_url`.** The single biggest motion-discipline lever; costs nothing.

## The conveyor as it stands

```
hooks-batch.json (id, subject?, persona, background, line, voice?)
  → frames   Gemini 3 contact sheet, geometry-locked pair, fail-loud crop   $0.14
  → video    Kling v3 Standard 720p, START+END anchored, frozen-stare prompt $0.63
  → revoice  ElevenLabs STS, voice from batch (default Matilda)              ~$0.01
  → output/hooks/<id>/final.mp4 (720×1280)
```

Fully automatic; `--dry-run` quotes, `--max-spend` caps, state.json resumes.
Expected variance that is NOT a defect: exact second of the head turn,
micro-expression intensity, background detail drift between variants.

## Open items (known, accepted)

- START-frame gaze side is fixed to the subject's left in the prompt; if a
  batch wants right-side gazes, that is a prompt change, not a batch field.
- Image-model relapses (~1 in 3–4 runs by today's sample) cost $0.14 each;
  acceptable, watch the rate.
- TTS cents are not tracked in `spendUsd` (only the $0.01 STS quote).
