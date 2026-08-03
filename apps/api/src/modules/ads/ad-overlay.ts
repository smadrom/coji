/**
 * Builds the RenderAdOverlay for an ad project (projects.ad_brief_id set).
 *
 * The REAL timeline is derived from provider clip durations + trims — the
 * beats' timeFrom/timeTo are lint/UI targets only (word-level timestamps do
 * not exist, see the design spec). Beats map to clips POSITIONALLY: the i-th
 * beat (sorted by idx) narrates the i-th clip in export order, guaranteed by
 * the production fan-out (clips are created in beat-idx order).
 *
 * buildAdOverlay is pure (unit-tested); loadAdOverlayForProject is the
 * DB-bound loader used by the render stage (server-side signed URLs) and the
 * editor-preview route (browser URLs) — both pass their signer via `sign`.
 */
import type { AdBeat } from '@coji/shared/compliance';
import type { RenderAdOverlay } from '@coji/shared/providers';
import { eq, inArray } from 'drizzle-orm';
import { adBriefs, uiTemplates } from '../../db/tables.ts';

// biome-ignore lint/suspicious/noExplicitAny: structural surface over Drizzle's db/tx
type AnyDb = any;

/** End card length (design spec: ~4s, no CTA button). */
export const AD_END_CARD_SECONDS = 4;

/**
 * Timeline fallback for a clip whose duration the provider never returned.
 * The factbase's typical beat length; tech QC verifies the real output
 * duration, so an off estimate here is caught, not shipped silently.
 *
 * Only reachable via the PURE builder: loadAdOverlayForProject refuses an
 * un-trimmed null-duration clip (AdOverlayError) so an export never ships an
 * overlay timeline estimated from this fallback (that misaligned the windows
 * → QC duration/timeline_sum failure → refund loop).
 */
export const AD_FALLBACK_CLIP_SECONDS = 6.5;

/**
 * A clip in the composition has no provider duration and no trim to derive a
 * window from — the overlay timeline would be guesswork. Reject the export
 * (409 via the routes' domain-error mapping) with an actionable message
 * instead of rendering → QC-failing → refunding in a loop.
 */
export class AdOverlayError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = 'AdOverlayError';
  }
}

export interface AdOverlayClipInput {
  /** Clip id — only used to make the AdOverlayError message actionable. */
  id?: string;
  script: string;
  durationSeconds: number | null;
  /** Editor trims, frames @30fps (null until trimmed). */
  trimStartFrame: number | null;
  trimEndFrame: number | null;
}

/** Effective clip length: the applied trim wins, then the real duration, then the fallback. */
export function effectiveClipSeconds(
  clip: Pick<AdOverlayClipInput, 'durationSeconds' | 'trimStartFrame' | 'trimEndFrame'>,
): number {
  if (
    clip.trimStartFrame != null &&
    clip.trimEndFrame != null &&
    clip.trimEndFrame > clip.trimStartFrame
  ) {
    return (clip.trimEndFrame - clip.trimStartFrame) / 30;
  }
  return clip.durationSeconds ?? AD_FALLBACK_CLIP_SECONDS;
}

/** "$42.00" from 4200. */
export function formatAmountCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export interface AdOverlayBriefInput {
  balanceCents: number;
  lengthSeconds: number;
  endCardSlogan: string;
  disclaimerText: string;
  beats: AdBeat[];
}

export interface AdOverlayTemplateInput {
  kind: 'balance' | 'paypal';
  imageUrl: string;
  textRegion: { x: number; y: number; fontSize: number };
}

/**
 * Pure builder (no DB, no signing — asset URLs arrive ready). `clips` must be
 * in EXPORT order (order_idx); `templates` should cover every uiTemplate kind
 * the beats reference (a missing kind silently drops that overlay — the seed
 * provides both kinds).
 */
export function buildAdOverlay(args: {
  brief: AdOverlayBriefInput;
  clips: AdOverlayClipInput[];
  templates: AdOverlayTemplateInput[];
  endCardIconUrl?: string;
  musicUrl?: string;
}): RenderAdOverlay {
  const { brief, clips, templates, endCardIconUrl, musicUrl } = args;
  const sortedBeats = [...brief.beats].sort((a, b) => a.idx - b.idx);

  // Real timeline: cumulative effective clip lengths.
  const windows: { from: number; to: number }[] = [];
  let cursor = 0;
  for (const clip of clips) {
    const dur = effectiveClipSeconds(clip);
    windows.push({ from: cursor, to: cursor + dur });
    cursor += dur;
  }

  const subtitles = clips.map((clip, i) => ({
    from: windows[i]!.from,
    to: windows[i]!.to,
    text: clip.script,
  }));

  const uiOverlays: RenderAdOverlay['uiOverlays'] = [];
  for (let i = 0; i < sortedBeats.length && i < windows.length; i++) {
    const beat = sortedBeats[i]!;
    if (beat.uiTemplate === 'none') continue;
    const template = templates.find((t) => t.kind === beat.uiTemplate);
    if (!template) continue;
    uiOverlays.push({
      from: windows[i]!.from,
      to: windows[i]!.to,
      templateUrl: template.imageUrl,
      amountText: formatAmountCents(brief.balanceCents),
      region: template.textRegion,
    });
  }

  return {
    subtitles,
    disclaimerText: brief.disclaimerText,
    ...(musicUrl ? { musicUrl } : {}),
    endCard: {
      ...(endCardIconUrl ? { iconUrl: endCardIconUrl } : {}),
      slogan: brief.endCardSlogan,
      durationS: AD_END_CARD_SECONDS,
    },
    uiOverlays,
    expectedDurationSeconds: brief.lengthSeconds,
  };
}

/**
 * Result of the overlay load: the built overlay (null in clean-montage mode)
 * plus the brief's `renderOverlays` flag so callers can branch on it.
 */
export interface AdOverlayLoad {
  overlay: RenderAdOverlay | null;
  renderOverlays: boolean;
}

/**
 * DB loader: brief + ui_templates + per-clip timeline inputs → overlay with
 * every asset key resolved through `sign`. `requestTrims` (the editor's
 * unsaved positional trims) override persisted trims, mirroring
 * buildComposition's resolveTrim. Returns null when the brief is gone
 * (projects.ad_brief_id is ON DELETE SET NULL). Throws AdOverlayError (409)
 * when a clip has no provider duration AND no trim to derive its window from.
 *
 * Clean-montage mode (brief.render_overlays = false): the overlay is NOT built
 * (and the fail-fast doesn't apply — a plain concat export needs no timeline),
 * so the render ships the stitched clips only and the runner skips QC.
 */
export async function loadAdOverlayForProject(
  db: AnyDb,
  args: {
    briefId: string;
    clips: AdOverlayClipInput[];
    requestTrims?: ({ startFrom: number; endAt: number } | undefined)[];
    sign: (key: string) => string | Promise<string>;
  },
): Promise<AdOverlayLoad | null> {
  const briefRows = await db.select().from(adBriefs).where(eq(adBriefs.id, args.briefId)).limit(1);
  const brief = briefRows[0] as typeof adBriefs.$inferSelect | undefined;
  if (!brief) return null;

  // Clean montage: no overlay, no QC — skip the build (and its fail-fast).
  if (brief.renderOverlays === false) return { overlay: null, renderOverlays: false };

  const usedKinds = [
    ...new Set(brief.beats.map((b) => b.uiTemplate).filter((k) => k !== 'none')),
  ] as ('balance' | 'paypal')[];
  const templateRows = usedKinds.length
    ? await db.select().from(uiTemplates).where(inArray(uiTemplates.kind, usedKinds))
    : [];

  const signOptional = async (key: string | null): Promise<string | undefined> =>
    key ? args.sign(key) : undefined;

  const clips: AdOverlayClipInput[] = args.clips.map((c, i) => {
    const req = args.requestTrims?.[i];
    const override =
      req && req.endAt > req.startFrom
        ? { trimStartFrame: req.startFrom, trimEndFrame: req.endAt }
        : {};
    return { ...c, ...override };
  });

  // Fail fast (not probe): a null provider duration with NO trim to fall back
  // on would make effectiveClipSeconds guess AD_FALLBACK_CLIP_SECONDS → the
  // overlay windows misalign with the real render → tech QC fails the export
  // → refund → re-export fails identically. A trimmed clip is fine: its window
  // comes from the trim, never from the provider duration.
  for (const clip of clips) {
    const trimmed =
      clip.trimStartFrame != null &&
      clip.trimEndFrame != null &&
      clip.trimEndFrame > clip.trimStartFrame;
    if (clip.durationSeconds == null && !trimmed) {
      throw new AdOverlayError(
        `clip ${clip.id ?? '(unknown)'} has no duration from the provider yet — wait for the animation to settle fully or trim it in the editor`,
      );
    }
  }

  return {
    overlay: buildAdOverlay({
      brief: {
        balanceCents: brief.balanceCents,
        lengthSeconds: brief.lengthSeconds,
        endCardSlogan: brief.endCardSlogan,
        disclaimerText: brief.disclaimerText,
        beats: brief.beats,
      },
      clips,
      templates: await Promise.all(
        templateRows.map(async (t: typeof uiTemplates.$inferSelect) => ({
          kind: t.kind,
          imageUrl: await args.sign(t.imageRef),
          textRegion: t.textRegion,
        })),
      ),
      endCardIconUrl: await signOptional(brief.endCardIconRef),
      musicUrl: await signOptional(brief.musicRef),
    }),
    renderOverlays: true,
  };
}
