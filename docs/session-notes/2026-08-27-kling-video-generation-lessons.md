# Kling video generation for H01 hooks — lessons (2026-08-27)

How the H01V01 hook was finally produced at reference quality, after three
paid runs that each failed differently. Read this before the next hook —
it maps which model class to use, which prompts work, and which fal API
details bite.

Winning run: `output/h01/runs/H01V01-hook-kling-v3pro-2026-08-27T1229/`
(Kling Video v3 Pro i2v, native audio, 5s, $0.84, 1080×1920).
Re-voice to Matilda: `revoice-h01v01-hook.ts` via `fal-ai/kling-video/lipsync`
($0.014 per 5s).

## The one rule

**Audio-driven avatars and prompt-driven video are different tools, not
different price tiers of one tool.**

- `kling-video/ai-avatar/*` — the audio waveform drives the mouth AND the
  face. Speech in the track = the face talks; silence = ambient. Expression
  is constrained by the audio timeline. Use only when lip-sync to a fixed
  voice file is the dominant constraint.
- `kling-video/v3/*` i2v (+ optional native audio) — the model times the
  emotion itself and speaks the line from the prompt. Expression quality is
  what you see in the Kling web app. Then re-voice with a lip-sync pass if
  the voice identity must be yours.

For emotion-first hooks (H01: hold surprise ~2s, then speak) the avatar
class is structurally wrong; v3 + re-voice is the working shape.

## The failure ladder (each run, what it taught)

1. **avatar v2 + old master** (opener at 0.384s): she starts talking at 0.4s —
   the surprise beat never happens. Audio drives the face; the motion prompt
   loses to the waveform.
2. **avatar v2 + brisk master** (opener at 1.05s, drift 0): timeline finally
   correct, expression still wooden. Audio conditioning itself flattens
   expression — this is the model, not the prompt.
3. **avatar v2 + 4.6s hook** (2.4s silence before speech): visibly better,
   still ~2x weaker than v3. Confirmed the ceiling is the model class.
4. **v3/pro i2v, audio on, simple prompt**: reference-level on the first try.
   ~2s held surprise → turn → palm to cheek → speech → smile.

## Working recipes

**v3 probe (the winner):** `start_image_url` = accepted 720×1280 START frame,
`duration: "5"`, `generate_audio: true`, prompt of four plain sentences:

> Handheld front-camera selfie at home. She looks ahead in surprise, frozen,
> holding the reaction, hand on her chest. Then she turns her face to the
> camera, brings her open palm to her cheek, and says: "giiirl… what is
> that?" Subtle realistic motion, stable identity and background.

- One sentence per beat. Choreographed micro-direction ("does not look into
  the lens yet… while moving the hand from her chest to…") produced *worse*,
  more mechanical acting than the plain beat list. Simple wins.
- Put the spoken line verbatim in the prompt. For English speech use
  lowercase; acronyms/proper nouns in uppercase (fal docs).
- `end_image_url` exists (start→end frame pairs) — untested lever; our
  START/END contact-sheet pair is made for it.
- i2v has no `aspect_ratio` param: output follows the input image;
  720×1280 in → 1080×1920 out on v3/pro (matches the H01 delivery spec).

**ElevenLabs pacing:** steer timing with punctuation/tags
(`[excited] Giiirl! [curious] what is that?`), never the `speed` parameter
and never time-stretch afterwards. Alignment `characters` include the
`[tags]` themselves — strip bracketed spans before computing phrase ranges.
Re-layout = silence insert only (`adelay`); `REGEN_FROM_RAW=<dir>` reuses a
saved take without re-paying TTS.

**Re-voice:** measure the video's speech onset first
(`ffmpeg -af silencedetect=noise=-35dB:d=0.25`), delay the opener to that
onset (`adelay`), trim to the video length, then
`fal-ai/kling-video/lipsync/audio-to-video` with `{video_url, audio_url}`.
Video must be 2–10s, 720p/1080p, ≤100MB; audio 2–60s, ≤5MB.

## fal API gotchas

- **Status/result URLs use the app base** (first two path segments:
  `fal-ai/kling-video`), NOT the full model path — full path returns
  `HTTP 405` after a successful submit. Submit: `POST queue.fal.run/{model}`;
  poll: `GET queue.fal.run/{appBase}/requests/{id}/status` and `/requests/{id}`.
- Keep a resume manifest with `requestId` per paid call: a crashed/timed-out
  script resumes polling for free instead of re-paying (saved us twice).
- ai-avatar lineup exists only at v2 (standard/pro). There is no avatar v3;
  v3 is the general video line.

## Cost map (fal, verified 2026-08-27)

| Model | Price | Use |
|---|---|---|
| ai-avatar v2 standard | $0.0562/s | lip-sync-bound talking head only |
| ai-avatar v2 pro | $0.115/s | same class, more fidelity |
| v3/pro i2v | $0.112/s (audio off) / $0.168/s (audio on) | emotion-first video |
| o3/standard i2v | $0.084/s / $0.112/s | cheaper v3 line |
| kling lipsync | $0.014 per 5s | re-voice pass |
| ElevenLabs v3 | ~140 chars ≈ cents | locked voice master |

## Spend rule (user decision, 2026-08-27)

Do not economize on the creative-defining link (the video model). Economize
on technical passes: relayout $0 (from saved raws), lipsync $0.014, TTS
cents. "Most expensive" is not the heuristic — right class per link is; the
cheap avatar lost because it was the wrong class, not because it was cheap.

## Corrections from the 2026-08-28 conveyor run

- **Resolution: the H01 delivery spec claim was wrong.** This doc said
  "720×1280 in → 1080×1920 out matches the H01 delivery spec" — it does not.
  User requirement (2026-08-28): photos may be HD, VIDEO IS 720 ONLY. The
  conveyor uses Kling v3 **Standard** ($0.126/s audio on), which renders
  720×1280 natively — resolution chosen at the model, never post-scaled.
- **Re-voice: STS replaced the lipsync approach.** The TTS-master + adelay +
  Kling lipsync chain is fragile to Kling's speech-onset variance (3.0s one
  day, 3.8s the next) and broke the first conveyor run (re-voice placed on a
  breath at 0.66s → line heard twice). ElevenLabs speech-to-speech converts
  the timbre of the Kling native track while keeping its exact timing —
  no onset measurement, no lipsync pass, works for any line. Use
  `eleven_multilingual_sts_v2` + mux with `-c:v copy`.
