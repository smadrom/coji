/**
 * TypeBox schemas for the GCO ads module (ad-mode).
 *
 * Single source of truth for route validation + OpenAPI. Literal unions are
 * spelled out explicitly (Elysia loses literals through .map()) and locked to
 * the @coji/shared/compliance value lists via `satisfies` + a runtime drift
 * guard — same pattern as modules/projects/schema.ts.
 */
import {
  AD_BRIEF_STATUSES,
  AD_PLATFORMS,
  AVATAR_STATUSES,
  UI_TEMPLATE_KINDS,
} from '@coji/shared/compliance';
import { type Static, t } from 'elysia';

const AD_PLATFORM_LITERALS = [
  'applovin',
  'google',
] as const satisfies readonly (typeof AD_PLATFORMS)[number][];

const AVATAR_STATUS_LITERALS = [
  'pending',
  'approved',
  'rejected',
] as const satisfies readonly (typeof AVATAR_STATUSES)[number][];

const AD_BRIEF_STATUS_LITERALS = [
  'draft',
  'lint_failed',
  'ready',
  'in_production',
  'done',
] as const satisfies readonly (typeof AD_BRIEF_STATUSES)[number][];

const UI_TEMPLATE_LITERALS = [
  'none',
  'balance',
  'paypal',
] as const satisfies readonly (typeof UI_TEMPLATE_KINDS)[number][];

for (const [name, literals, source] of [
  ['AdPlatform', AD_PLATFORM_LITERALS, AD_PLATFORMS],
  ['AvatarStatus', AVATAR_STATUS_LITERALS, AVATAR_STATUSES],
  ['AdBriefStatus', AD_BRIEF_STATUS_LITERALS, AD_BRIEF_STATUSES],
  ['UiTemplateKind', UI_TEMPLATE_LITERALS, UI_TEMPLATE_KINDS],
] as const) {
  if (literals.length !== source.length || !literals.every((v, i) => v === source[i])) {
    throw new Error(`${name} literals drifted from @coji/shared/compliance`);
  }
}

export const AdPlatformSchema = t.Union([t.Literal('applovin'), t.Literal('google')]);
export const AvatarStatusSchema = t.Union([
  t.Literal('pending'),
  t.Literal('approved'),
  t.Literal('rejected'),
]);
export const AdBriefStatusSchema = t.Union([
  t.Literal('draft'),
  t.Literal('lint_failed'),
  t.Literal('ready'),
  t.Literal('in_production'),
  t.Literal('done'),
]);
export const UiTemplateKindSchema = t.Union([
  t.Literal('none'),
  t.Literal('balance'),
  t.Literal('paypal'),
]);

/** Beats cap — mirrors MAX_CLIPS_PER_PROJECT (a brief becomes the clip list). */
export const MAX_AD_BEATS = 20;

export const AdBeatSchema = t.Object({
  idx: t.Integer({ minimum: 1 }),
  timeFrom: t.Number({ minimum: 0 }),
  timeTo: t.Number({ minimum: 0 }),
  voLine: t.String({ minLength: 1 }),
  avatarAction: t.String(),
  uiTemplate: UiTemplateKindSchema,
});
export type AdBeatDto = Static<typeof AdBeatSchema>;

export const LintViolationSchema = t.Object({
  rule: t.String(),
  severity: t.Union([t.Literal('error'), t.Literal('warning')]),
  beatIdx: t.Optional(t.Integer()),
  message: t.String(),
});
export type LintViolationDto = Static<typeof LintViolationSchema>;

// --- Briefs ----------------------------------------------------------------

export const CreateAdBriefBodySchema = t.Object({
  title: t.String({ minLength: 1 }),
  platform: AdPlatformSchema,
  balanceCents: t.Integer({ minimum: 0 }),
  lengthSeconds: t.Optional(t.Integer({ minimum: 10, maximum: 120 })),
  endCardSlogan: t.String({ minLength: 1 }),
  endCardIconRef: t.Optional(t.Union([t.String(), t.Null()])),
  musicRef: t.Optional(t.Union([t.String(), t.Null()])),
  disclaimerText: t.Optional(t.String({ minLength: 1 })),
  /**
   * Clean-montage mode: false → the export is the stitched clips ONLY (no
   * subtitles/ticker/end card/UI overlays, no QC). Default true (full ad).
   */
  renderOverlays: t.Optional(t.Boolean()),
  beats: t.Array(AdBeatSchema, { minItems: 1, maxItems: MAX_AD_BEATS }),
});
export type CreateAdBriefBodyDto = Static<typeof CreateAdBriefBodySchema>;

export const UpdateAdBriefBodySchema = t.Partial(CreateAdBriefBodySchema);
export type UpdateAdBriefBodyDto = Static<typeof UpdateAdBriefBodySchema>;

export const AdBriefSchema = t.Object({
  id: t.String({ format: 'uuid' }),
  userId: t.String(),
  title: t.String(),
  platform: AdPlatformSchema,
  balanceCents: t.Integer(),
  lengthSeconds: t.Integer(),
  endCardSlogan: t.String(),
  endCardIconRef: t.Union([t.String(), t.Null()]),
  musicRef: t.Union([t.String(), t.Null()]),
  disclaimerText: t.String(),
  renderOverlays: t.Boolean(),
  beats: t.Array(AdBeatSchema),
  lintViolations: t.Union([t.Array(LintViolationSchema), t.Null()]),
  status: AdBriefStatusSchema,
  avatarV1Id: t.Union([t.String({ format: 'uuid' }), t.Null()]),
  avatarV2Id: t.Union([t.String({ format: 'uuid' }), t.Null()]),
  createdAt: t.String({ format: 'date-time' }),
  updatedAt: t.String({ format: 'date-time' }),
});
export type AdBriefDto = Static<typeof AdBriefSchema>;

export const AdBriefListSchema = t.Array(AdBriefSchema);

export const StartVersionsBodySchema = t.Object({
  avatarV1Id: t.String({ format: 'uuid' }),
  avatarV2Id: t.String({ format: 'uuid' }),
});
export type StartVersionsBodyDto = Static<typeof StartVersionsBodySchema>;

export const StartVersionsResponseSchema = t.Object({
  briefId: t.String({ format: 'uuid' }),
  status: AdBriefStatusSchema,
  projectV1Id: t.String({ format: 'uuid' }),
  projectV2Id: t.String({ format: 'uuid' }),
});
export type StartVersionsResponseDto = Static<typeof StartVersionsResponseSchema>;

export const AdVersionProjectSchema = t.Object({
  projectId: t.String({ format: 'uuid' }),
  versionLabel: t.String(),
  status: t.String(),
});
export const AdVersionProjectListSchema = t.Array(AdVersionProjectSchema);

// --- Avatars ---------------------------------------------------------------

export const CreateAvatarBodySchema = t.Object({
  name: t.String({ minLength: 1 }),
  imageRef: t.String({ minLength: 1 }),
  /** Extra angle-variant photo keys (max 5); imageRef stays the primary variant. */
  imageRefs: t.Optional(t.Array(t.String({ minLength: 1 }), { maxItems: 5 })),
  voiceId: t.String({ minLength: 1 }),
  locale: t.Optional(t.String({ minLength: 1 })),
  gender: t.Optional(t.Union([t.Literal('female'), t.Literal('male')])),
});
export type CreateAvatarBodyDto = Static<typeof CreateAvatarBodySchema>;

export const AvatarSchema = t.Object({
  id: t.String({ format: 'uuid' }),
  userId: t.String(),
  name: t.String(),
  imageRef: t.String(),
  /** Extra angle-variant photo keys (null = single angle). */
  imageRefs: t.Union([t.Array(t.String()), t.Null()]),
  // Browser-loadable signed URL of the reference photo (null when no signer
  // is configured, e.g. in-memory test wiring).
  imageUrl: t.Optional(t.Union([t.String(), t.Null()])),
  voiceId: t.String(),
  locale: t.String(),
  gender: t.String(),
  status: AvatarStatusSchema,
  createdAt: t.String({ format: 'date-time' }),
  updatedAt: t.String({ format: 'date-time' }),
});
export type AvatarDto = Static<typeof AvatarSchema>;

export const AvatarListSchema = t.Array(AvatarSchema);

export const AvatarPhotoResponseSchema = t.Object({ imageRef: t.String() });
export type AvatarPhotoResponseDto = Static<typeof AvatarPhotoResponseSchema>;

// --- Ad overlay (editor preview + render payload mirror) --------------------

export const RenderSubtitleSchema = t.Object({
  from: t.Number(),
  to: t.Number(),
  text: t.String(),
});

export const RenderEndCardSchema = t.Object({
  iconUrl: t.Optional(t.String()),
  slogan: t.String(),
  durationS: t.Number(),
});

export const RenderUiOverlayRegionSchema = t.Object({
  x: t.Number(),
  y: t.Number(),
  fontSize: t.Number(),
});

export const RenderUiOverlaySchema = t.Object({
  from: t.Number(),
  to: t.Number(),
  templateUrl: t.String(),
  amountText: t.String(),
  region: RenderUiOverlayRegionSchema,
});

/** Mirrors RenderAdOverlay (@coji/shared/providers) for the preview route. */
export const AdOverlaySchema = t.Object({
  subtitles: t.Array(RenderSubtitleSchema),
  disclaimerText: t.String(),
  musicUrl: t.Optional(t.String()),
  endCard: RenderEndCardSchema,
  uiOverlays: t.Array(RenderUiOverlaySchema),
  expectedDurationSeconds: t.Number(),
});
export type AdOverlayDto = Static<typeof AdOverlaySchema>;
