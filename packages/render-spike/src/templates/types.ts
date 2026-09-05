/** Template system types (design: docs/superpowers/specs/2026-09-05-template-system-design.md).
 *  Template = timeline structure, not assets. Plain TS interfaces + imperative
 *  guards returning error lists — repo convention, no zod in scripts. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface TemplateAudioConfig {
  /** Integrated loudness target of the final mix (H01: -10, matches the approved V01 reference). */
  masterTargetLufs: number;
  /** Correction pass triggers when |mix - target| exceeds this (H01: 1.0). */
  masterToleranceLu: number;
  /** Bed sits this many LU under the narration before sidechain ducking (H01: 9). */
  bedBelowNarrationLu: number;
  sampleRate: number;
}

/** Consumed by the runner today: only `id` and `fps` (render-template.ts);
 *  fps is additionally guarded to 30 against the composition's fixed
 *  registration. `width`/`height`/`disclosureBarPx`/`audio` are descriptive
 *  until wired into the composition and the premix — the runner throws when
 *  width/height/fps diverge from the registered 1080x1920@30. */
export interface TemplateConfig {
  id: string;
  fps: number;
  width: number;
  height: number;
  /** Permanent disclosure bar height, px (H01: 80). */
  disclosureBarPx: number;
  audio: TemplateAudioConfig;
}

export interface VideoManifestSlots {
  /** Gen-clip mp4 — covers the picture for the first N sec, muted. */
  genClip: string;
  /** Gameplay mp4 — plays continuously from 0:00 under everything. */
  gameplay: string;
  /** Source time (sec) where the gameplay underlay starts. */
  gameplayStartSec: number;
  /** Endcard mp4 — covers the picture for the last M sec, muted. */
  endcard: string;
  /** Draft voiceover audio (wav/mp3) — the STS source. */
  draftVoiceover: string;
  /** ElevenLabs voice_id for STS; null = keep the draft voice (free dry runs). */
  voiceId: string | null;
  /** StylePreset id from h01/style-presets.ts; undefined = approved v18 default. */
  captionPreset?: string;
}

export interface VideoManifest {
  /** Used as the output directory name — must be path-safe. */
  videoId: string;
  /** Template id, e.g. 't1' → templates/t1.json. */
  template: string;
  slots: VideoManifestSlots;
  /** Verbatim voiceover text — forced alignment needs the exact transcript. */
  transcript: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(errors: string[], v: unknown, field: string, minExclusive: number): void {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= minExclusive) {
    errors.push(`${field} must be > ${minExclusive}`);
  }
}

export function validateTemplateConfig(c: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(c)) return ['template config must be an object'];
  if (typeof c.id !== 'string' || c.id.length === 0) errors.push('id must be a non-empty string');
  num(errors, c.fps, 'fps', 0);
  num(errors, c.width, 'width', 0);
  num(errors, c.height, 'height', 0);
  num(errors, c.disclosureBarPx, 'disclosureBarPx', 0);
  if (!isObj(c.audio)) {
    errors.push('audio must be an object');
  } else {
    num(errors, c.audio.masterToleranceLu, 'audio.masterToleranceLu', 0);
    num(errors, c.audio.bedBelowNarrationLu, 'audio.bedBelowNarrationLu', 0);
    num(errors, c.audio.sampleRate, 'audio.sampleRate', 0);
    if (
      typeof c.audio.masterTargetLufs !== 'number' ||
      !Number.isFinite(c.audio.masterTargetLufs)
    ) {
      errors.push('audio.masterTargetLufs must be a finite number');
    }
  }
  return errors;
}

export function validateManifestStructure(m: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(m)) return ['manifest must be an object'];
  if (
    typeof m.videoId !== 'string' ||
    !/^[A-Za-z0-9._-]+$/.test(m.videoId) ||
    /^\.+$/.test(m.videoId)
  ) {
    errors.push('videoId must be non-empty and path-safe ([A-Za-z0-9._-])');
  }
  if (typeof m.template !== 'string' || m.template.length === 0) {
    errors.push('template must be a non-empty string');
  }
  if (!isObj(m.slots)) {
    errors.push('slots must be an object');
  } else {
    for (const key of ['genClip', 'gameplay', 'endcard', 'draftVoiceover'] as const) {
      if (typeof m.slots[key] !== 'string' || (m.slots[key] as string).length === 0) {
        errors.push(`slots.${key} must be a non-empty string`);
      }
    }
    if (
      typeof m.slots.gameplayStartSec !== 'number' ||
      !Number.isFinite(m.slots.gameplayStartSec) ||
      m.slots.gameplayStartSec < 0
    ) {
      errors.push('slots.gameplayStartSec must be a finite number >= 0');
    }
    if (
      m.slots.voiceId !== null &&
      (typeof m.slots.voiceId !== 'string' || m.slots.voiceId.length === 0)
    ) {
      errors.push('slots.voiceId must be null or a non-empty string');
    }
    if (m.slots.captionPreset !== undefined && typeof m.slots.captionPreset !== 'string') {
      errors.push('slots.captionPreset must be a string when present');
    }
  }
  if (typeof m.transcript !== 'string' || m.transcript.trim().length === 0) {
    errors.push('transcript must be a non-empty string');
  }
  return errors;
}

export function loadTemplateConfig(templatesDir: string, id: string): TemplateConfig {
  const path = join(templatesDir, `${id}.json`);
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const errors = validateTemplateConfig(raw);
  if (errors.length) throw new Error(`invalid template ${path}:\n- ${errors.join('\n- ')}`);
  return raw as TemplateConfig;
}

export function loadManifest(path: string): VideoManifest {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const errors = validateManifestStructure(raw);
  if (errors.length) throw new Error(`invalid manifest ${path}:\n- ${errors.join('\n- ')}`);
  return raw as VideoManifest;
}
