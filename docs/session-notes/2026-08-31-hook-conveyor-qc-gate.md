# Hook conveyor — QC gate + prompt rollback (2026-08-31)

Status: current. Supersedes the "expected variance" stance of 2026-08-28 for
speech timing and line text — both are now verified, not hoped for.

## What happened

H02V02 (woman, kitchen, "giiirl… what is that?") took 4 paid video takes:

| take | prompt | result |
|---|---|---|
| 1 | v3 frozen-stare (HEAD) | DEFECT: speech BEFORE the head turn |
| 2 | v3 frozen-stare (HEAD) | timing ok (3.39s), text ok per transcript |
| 3 | rolled back to fcfd632 | DEFECT: "G girl, what is that?" (Kling spells letters) |
| 4 | fcfd632 + cfg_scale 0.8 + QC gate | PASS: speech 2.56s, transcript "Girl, what is that?" |

Total spend on the variant: $2.70 (frames $0.14 + 4 videos + revoices + QC).

## Decisions (user-directed 2026-08-31)

1. **videoPrompt rolled back to the fcfd632 wording** ("looks ahead in
   surprise, frozen… turns her face… open palm to her cheek") — the version
   behind the passing 2026-08-28 morning takes. The v3 rewrite coincided with
   speech-onset drift. `prompts.ts` keeps subject pronouns; tests updated.
2. **QC gate after every video take** (`stages/qc.ts`): (a) TIMING — speech
   onset by silencedetect must be >= 1.7s; (b) TEXT — track transcribed via
   OpenRouter Gemini 2.5 Flash (~$0.002), normalized compare vs the batch
   line (catches "G girl", "But are you seeing this?"). Defect = archived
   under take<N>/ + automatic re-roll, max 3 paid takes per variant,
   --max-spend still caps everything. Verdicts saved to qc-take<N>.json.
3. **cfg_scale 0.8** (default 0.5): stick harder to the prompt.
4. **Rejected takes auto-archive** into take<N>/ — no more pile-ups in the
   variant dir.

## Hard-won facts (cost money/pain to learn)

- **fal rejects multi_prompt + end_image_url** (HTTP 422 at submit):
  shot-structured timing and the END anchor are mutually exclusive in Kling
  v3. We keep the END anchor (bigger visual lever) and get determinism from
  QC re-roll instead. videoShots() kept in prompts.ts for the record, unused.
- **The "good old takes" were not all clean.** Transcription of 2026-08-28
  outputs: H02V01 said "Girl, what is that?" (fine, but no elongation),
  H03V01 said "But are you seeing this?" — "bro" became "But" and nobody
  checked. Text drift existed from day one; visual-only review missed it.
- **Resume poison**: a request that fails AFTER submit (async validation
  error) leaves requestIds.video set; the next run "resumes" the poisoned
  request and fails identically forever. Manual clear fixed it; candidates
  for automation: clear requestId when the failure is a fal 4xx.
- **Kling line spelling is a lottery.** "giiirl…" was read correctly, as
  "Girl", and as "G girl" on different takes with identical prompt+frames.
  Only verification + re-roll gives a constant result.

## The conveyor as it now stands

```
hooks-batch.json (id, subject?, persona, background, line, voice?)
  → frames   Gemini 3 contact sheet, geometry-locked pair, fail-loud crop   $0.14
  → video    Kling v3 Standard 720p, START+END anchored, cfg_scale 0.8      $0.63
  → qc       silencedetect timing + Gemini transcript vs line               ~$0.002
             defect → take<N>/ archive + auto re-roll (max 3 takes)
  → revoice  ElevenLabs STS, voice from batch (default Matilda)             ~$0.01
  → output/hooks/<id>/final.mp4 (720×1280)
```

Tests: 35 pass in hook-conveyor (incl. QC normalization vs the real defect
cases). Typecheck clean for the module.
