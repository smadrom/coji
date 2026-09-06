# Ad Templates (T1) — offline render pipeline

[[Home]] · related: [[Pipeline]] · [[Providers]] · [[Gotchas]] · [[Runbook]]

Shipped 2026-09-05. Spec: `docs/superpowers/specs/2026-09-05-template-system-design.md`, plan + as-built notes: `docs/superpowers/plans/2026-09-05-template-system.md`, completion + live-run lessons: `docs/session-notes/2026-09-05-t1-template-system-done.md`.

## What it is

A template layer on top of the proven H01 pipeline for batch ad variants. **Template = timeline structure, not assets** — every slot is a variable: gen-clip, gameplay (+ start offset), endcard, draft voiceover, `voiceId`, caption preset.

**T1 timeline (variant A, замещение):** gameplay `OffthreadVideo` runs full-length underneath (its sound lives only in the pre-mixed audio input — every video layer is `muted`); the gen-clip covers the picture for the first N sec; the endcard covers the last M sec. Permanent 80px disclosure bar, karaoke word-highlight captions, 1080×1920 @ 30fps.

## One-command from-zero chain (2026-09-06)

`bun apps/api/src/scripts/ad-templates/run-t1-chain.ts <chain.json>` — creative input lives ONLY in the chain JSON (hook batch ref, voiceId, ttsBody, transcript, supplied gameplay + start, supplied endcard, captionPreset). The chain runs: hook-conveyor (START/END frames → video → QC → STS revoice) → draft VO assembly (hook audio + TTS body, so the VO is timed to the hook by construction) → manifest → T1 assembly. Every stage idempotent; rerun after a failure resumes, never re-pays.

**Asset rule (Bogdan 2026-09-06):** gameplay and endcard are SUPPLIED assets — the pipeline never generates or cuts them. The template's job is only: overlay hook + captions + assemble. First from-zero run: T1-ZERO-20260906 (h3max hook T1ZV01 $0.351 total, Course Creator voice).

## Pipeline (each stage = artifact on disk, paid stages idempotent)

```
manifest.json → narration.wav (STS revoice, or draft passthrough when voiceId=null)
  → probed.json (ffprobe, validated: gen-clip ≤ gameplay, coverage, fps ≥ 24)
  → audio_mixed.wav (sidechain premix, −10 LUFS target)
  → alignment.json (ElevenLabs forced alignment of the FINAL narration)
  → smoke render 3s → full render → <videoId>.mp4 + <videoId>_manifest.json
```

Run:

```bash
bun apps/api/src/scripts/ad-templates/assemble-template.ts path/to/manifest.json          # stages + smoke
bun apps/api/src/scripts/ad-templates/assemble-template.ts path/to/manifest.json --full   # + full render
```

Artifacts: `output/templates/<videoId>/work/` (gitignored). Rerun after a failed stage costs $0 — existing artifacts are reused. **Delete the work dir to redo.** Slot files must have distinct basenames ([[Gotchas]] — `serveFiles` keys by basename).

## Code map

- `packages/render-spike/src/templates/` — `types.ts` (config/manifest + validation, plain TS guards, no zod), `timeline.ts` (frame math + probe validation, pure), `caption-cues.ts` (forced alignment → `CaptionCue[]` directly, NO ASS round-trip; paging rules ported verbatim from `buildAss`), `TemplateAssemble.tsx` (registered in `root.tsx`), `render-template.ts` (runner, `--smoke`), `t1.json`, `manifest.example.json`.
- `apps/api/src/scripts/ad-templates/` — `probe.ts`, `revoice.ts` (ElevenLabs STS, constants from hook-conveyor), `premix.ts` (sidechain duck; narration normalized to −19 LUFS first), `align.ts` (forced alignment, idempotent), `assemble-template.ts` (orchestrator).
- Reused from H01: `CaptionBlock`, `DisclosureBar`, `serveFiles`, `style-presets.ts` (caption preset pool; `captionPreset` in the manifest, undefined = approved v18 default).

## Audio recipe (locked H01 V03 voicetest4)

Bed measured and gained to narration − 9 LU → sidechaincompress (0.015/10:1/15/500) → amix normalize=0 → alimiter limit=0.95 **level=false** → iterative correction toward −10 LUFS integrated (±1 LU, ≤3 passes, each pass clamped ±12 dB, bed gain clamped [−30, +12]). Narration is normalized to −19 LUFS first — STS output can arrive much quieter and the master correction otherwise asymptotes against the limiter ([[Gotchas#26]]).

## Gotchas specific to this pipeline

See [[Gotchas#26]]: normalize narration before premix; publish stage artifacts atomically (a partial artifact from a failed run is NOT a valid "done" marker); `CaptionBlock` concatenates cue spans without separators — non-first spans carry their own leading space; `t1.json` today only consumes `id` and `fps` (guard throws on other geometries).

## Open items

Caption highlight scale (spec says color/scale, `CaptionBlock` does color only — needs a founder decision); wire `t1.json` audio/dims when a second template arrives; live STS path exercised once (T1-TEST, Course Creator). Full list: `docs/session-notes/2026-09-05-t1-template-system-done.md` and [[Follow-ups]].
