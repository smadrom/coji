/**
 * Ads service (GCO ad-mode).
 *
 * Business logic for the avatar library and ad briefs, behind small ports
 * (AdsRepository / AdProductionPort) so the acceptance suite runs against
 * in-memory fakes with zero DB (same pattern as modules/projects/service.ts).
 * The compliance lint (@coji/shared/compliance) runs on EVERY brief save —
 * before any paid work: a brief with blocking violations is stored as
 * `lint_failed` and cannot start production. Warnings don't block.
 */
import {
  type AdBeat,
  type AdBriefStatus,
  type AdPlatform,
  type AvatarStatus,
  type LintViolation,
  hasLintErrors,
  lintAdBrief,
} from '@coji/shared/compliance';
import { type AuthContext, assertOwner } from '../auth/context.ts';
import type {
  AdBriefDto,
  AvatarDto,
  CreateAdBriefBodyDto,
  CreateAvatarBodyDto,
  StartVersionsBodyDto,
  StartVersionsResponseDto,
  UpdateAdBriefBodyDto,
} from './schema.ts';

// --- Records + inputs (storage-agnostic) ------------------------------------

export interface AdBriefRecord {
  id: string;
  userId: string;
  title: string;
  platform: AdPlatform;
  balanceCents: number;
  lengthSeconds: number;
  endCardSlogan: string;
  endCardIconRef: string | null;
  musicRef: string | null;
  disclaimerText: string;
  /** Clean-montage mode: false → export is the plain stitched clips (no overlays/QC). */
  renderOverlays: boolean;
  beats: AdBeat[];
  lintViolations: LintViolation[] | null;
  status: AdBriefStatus;
  avatarV1Id: string | null;
  avatarV2Id: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AvatarRecord {
  id: string;
  userId: string;
  name: string;
  imageRef: string;
  /** Extra angle-variant photo keys (null = single angle). */
  imageRefs: string[] | null;
  voiceId: string;
  locale: string;
  gender: string;
  status: AvatarStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type CreateBriefInput = CreateAdBriefBodyDto;
export type CreateAvatarInput = CreateAvatarBodyDto;

export interface UpdateBriefPatch extends UpdateAdBriefBodyDto {
  status?: AdBriefStatus;
  lintViolations?: LintViolation[];
  avatarV1Id?: string | null;
  avatarV2Id?: string | null;
}

// --- Ports ------------------------------------------------------------------

export interface AdsRepository {
  createBrief(
    input: CreateBriefInput & {
      userId: string;
      status: AdBriefStatus;
      lintViolations: LintViolation[];
    },
  ): Promise<AdBriefRecord>;
  updateBrief(id: string, patch: UpdateBriefPatch): Promise<AdBriefRecord | null>;
  findBriefById(id: string): Promise<AdBriefRecord | null>;
  listBriefsOwned(userId: string): Promise<AdBriefRecord[]>;
  createAvatar(input: CreateAvatarInput & { userId: string }): Promise<AvatarRecord>;
  findAvatarById(id: string): Promise<AvatarRecord | null>;
  listAvatarsOwned(userId: string): Promise<AvatarRecord[]>;
  setAvatarStatus(id: string, status: AvatarStatus): Promise<AvatarRecord | null>;
}

/**
 * Ad production port — the DB-bound V1/V2 fan-out (projects + frame + clips +
 * enqueueAnimation). Behind a port so acceptance tests inject a fake;
 * production wires the Drizzle impl (./production.ts).
 */
export interface AdProductionPort {
  startVersions(args: {
    caller: AuthContext;
    brief: AdBriefRecord;
    avatars: { v1: AvatarRecord; v2: AvatarRecord };
  }): Promise<{ projectV1Id: string; projectV2Id: string }>;
  /** The version projects spawned from this brief (empty before any start). */
  versionProjects(briefId: string): Promise<AdVersionProject[]>;
}

/** A version project spawned from a brief (V1/V2), for the brief page. */
export interface AdVersionProject {
  projectId: string;
  versionLabel: string;
  status: string;
}

/** Avatar reference-photo store (object storage in prod, fake in tests). */
export interface PhotoStore {
  put(bytes: Uint8Array, contentType: string): Promise<{ imageRef: string }>;
}

// --- Errors -----------------------------------------------------------------

export class AdBriefNotFoundError extends Error {
  readonly status = 404;
  constructor() {
    super('Not found');
    this.name = 'AdBriefNotFoundError';
  }
}

export class AvatarNotFoundError extends Error {
  readonly status = 404;
  constructor() {
    super('Not found');
    this.name = 'AvatarNotFoundError';
  }
}

export class BriefNotReadyError extends Error {
  readonly status = 409;
  constructor(status: string) {
    super(`brief must be 'ready' to start production, but is '${status}'`);
    this.name = 'BriefNotReadyError';
  }
}

export class BriefLockedError extends Error {
  readonly status = 409;
  constructor(status: string) {
    super(`brief in '${status}' can no longer be edited`);
    this.name = 'BriefLockedError';
  }
}

export class AvatarNotApprovedError extends Error {
  readonly status = 422;
  constructor(id: string, status: string) {
    super(`avatar ${id} must be 'approved', but is '${status}'`);
    this.name = 'AvatarNotApprovedError';
  }
}

export class SameAvatarError extends Error {
  readonly status = 422;
  constructor() {
    super('V1 and V2 must use two different avatars');
    this.name = 'SameAvatarError';
  }
}

export class ProductionNotConfiguredError extends Error {
  readonly status = 501;
  constructor() {
    super('Ad production stage is not configured on this service');
    this.name = 'ProductionNotConfiguredError';
  }
}

// --- DTO mapping ------------------------------------------------------------

export function toBriefDto(r: AdBriefRecord): AdBriefDto {
  return {
    id: r.id,
    userId: r.userId,
    title: r.title,
    platform: r.platform,
    balanceCents: r.balanceCents,
    lengthSeconds: r.lengthSeconds,
    endCardSlogan: r.endCardSlogan,
    endCardIconRef: r.endCardIconRef,
    musicRef: r.musicRef,
    disclaimerText: r.disclaimerText,
    renderOverlays: r.renderOverlays,
    beats: r.beats,
    lintViolations: r.lintViolations,
    status: r.status,
    avatarV1Id: r.avatarV1Id,
    avatarV2Id: r.avatarV2Id,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toAvatarDto(r: AvatarRecord): AvatarDto {
  return {
    id: r.id,
    userId: r.userId,
    name: r.name,
    imageRef: r.imageRef,
    imageRefs: r.imageRefs,
    voiceId: r.voiceId,
    locale: r.locale,
    gender: r.gender,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Drop `undefined` keys (explicit `null` is kept — it CLEARS a nullable field). */
function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function createAdsService(
  repo: AdsRepository,
  production?: AdProductionPort,
  opts?: { signPhoto?: (imageRef: string) => string | Promise<string> },
) {
  function requireProduction(): AdProductionPort {
    if (!production) throw new ProductionNotConfiguredError();
    return production;
  }

  async function ownedBriefOrThrow(caller: AuthContext, id: string): Promise<AdBriefRecord> {
    const record = await repo.findBriefById(id);
    if (!record) throw new AdBriefNotFoundError();
    assertOwner(record.userId, caller);
    return record;
  }

  async function ownedAvatarOrThrow(caller: AuthContext, id: string): Promise<AvatarRecord> {
    const record = await repo.findAvatarById(id);
    if (!record) throw new AvatarNotFoundError();
    assertOwner(record.userId, caller);
    return record;
  }

  /** DTO + a browser-loadable photo URL when a signer is configured. */
  async function withPhotoUrl(r: AvatarRecord): Promise<AvatarDto> {
    return {
      ...toAvatarDto(r),
      imageUrl: opts?.signPhoto ? await opts.signPhoto(r.imageRef) : null,
    };
  }

  return {
    // --- Briefs ---
    async createBrief(caller: AuthContext, input: CreateBriefInput): Promise<AdBriefDto> {
      const violations = lintAdBrief({
        platform: input.platform,
        balanceCents: input.balanceCents,
        lengthSeconds: input.lengthSeconds ?? 59,
        musicRef: input.musicRef ?? null,
        beats: input.beats,
      });
      const status: AdBriefStatus = hasLintErrors(violations) ? 'lint_failed' : 'ready';
      const record = await repo.createBrief({
        ...input,
        userId: caller.userId,
        status,
        lintViolations: violations,
      });
      return toBriefDto(record);
    },

    async listBriefs(caller: AuthContext): Promise<AdBriefDto[]> {
      const rows = await repo.listBriefsOwned(caller.userId);
      return rows.map(toBriefDto);
    },

    async getBrief(caller: AuthContext, id: string): Promise<AdBriefDto> {
      return toBriefDto(await ownedBriefOrThrow(caller, id));
    },

    async updateBrief(
      caller: AuthContext,
      id: string,
      patch: UpdateAdBriefBodyDto,
    ): Promise<AdBriefDto> {
      const current = await ownedBriefOrThrow(caller, id);
      if (current.status === 'in_production' || current.status === 'done') {
        throw new BriefLockedError(current.status);
      }
      const merged = { ...current, ...definedOnly(patch) };
      const violations = lintAdBrief({
        platform: merged.platform,
        balanceCents: merged.balanceCents,
        lengthSeconds: merged.lengthSeconds,
        musicRef: merged.musicRef,
        beats: merged.beats,
      });
      const status: AdBriefStatus = hasLintErrors(violations) ? 'lint_failed' : 'ready';
      const updated = await repo.updateBrief(id, {
        ...definedOnly(patch),
        status,
        lintViolations: violations,
      });
      return toBriefDto(updated as AdBriefRecord);
    },

    /**
     * Start V1/V2 production. Guards: brief is owned + `ready`; two DIFFERENT
     * owned + `approved` avatars. The fan-out itself lives behind the
     * AdProductionPort (DB-bound); on success the brief is `in_production`
     * with the chosen avatars persisted.
     */
    async start(
      caller: AuthContext,
      briefId: string,
      body: StartVersionsBodyDto,
    ): Promise<StartVersionsResponseDto> {
      const brief = await ownedBriefOrThrow(caller, briefId);
      if (brief.status !== 'ready') throw new BriefNotReadyError(brief.status);
      if (body.avatarV1Id === body.avatarV2Id) throw new SameAvatarError();

      const v1 = await ownedAvatarOrThrow(caller, body.avatarV1Id);
      if (v1.status !== 'approved') throw new AvatarNotApprovedError(v1.id, v1.status);
      const v2 = await ownedAvatarOrThrow(caller, body.avatarV2Id);
      if (v2.status !== 'approved') throw new AvatarNotApprovedError(v2.id, v2.status);

      const { projectV1Id, projectV2Id } = await requireProduction().startVersions({
        caller,
        brief,
        avatars: { v1, v2 },
      });
      await repo.updateBrief(briefId, {
        status: 'in_production',
        avatarV1Id: v1.id,
        avatarV2Id: v2.id,
      });
      return { briefId, status: 'in_production', projectV1Id, projectV2Id };
    },

    /** The brief's V1/V2 projects with their live FSM status (owner only). */
    async versionProjects(caller: AuthContext, briefId: string): Promise<AdVersionProject[]> {
      await ownedBriefOrThrow(caller, briefId);
      return requireProduction().versionProjects(briefId);
    },

    // --- Avatars ---
    async createAvatar(caller: AuthContext, input: CreateAvatarInput): Promise<AvatarDto> {
      const record = await repo.createAvatar({ ...input, userId: caller.userId });
      return withPhotoUrl(record);
    },

    async listAvatars(caller: AuthContext): Promise<AvatarDto[]> {
      const rows = await repo.listAvatarsOwned(caller.userId);
      return Promise.all(rows.map(withPhotoUrl));
    },

    async setAvatarStatus(
      caller: AuthContext,
      id: string,
      status: 'approved' | 'rejected',
    ): Promise<AvatarDto> {
      await ownedAvatarOrThrow(caller, id);
      const updated = await repo.setAvatarStatus(id, status);
      return withPhotoUrl(updated as AvatarRecord);
    },
  };
}

export type AdsService = ReturnType<typeof createAdsService>;
