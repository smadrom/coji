/**
 * Ads routes (GCO ad-mode) — mounted on the literal Eden .use() chain.
 * Prefix /ads: avatar library (photo upload + CRUD + approve/reject) and ad
 * briefs (CRUD with the compliance lint on every save + start V1/V2).
 * TypeBox schemas (./schema.ts) drive validation + OpenAPI; every route
 * resolves the caller via requireAuth and reads through the service, which
 * enforces the ownership guard.
 */
import { Elysia, t } from 'elysia';
import { OwnershipError, UnauthenticatedError, requireAuth } from '../auth/context.ts';
import { createStoragePhotoStore } from './photo-store.ts';
import {
  AdBriefListSchema,
  AdBriefSchema,
  AdVersionProjectListSchema,
  AvatarListSchema,
  AvatarPhotoResponseSchema,
  AvatarSchema,
  CreateAdBriefBodySchema,
  CreateAvatarBodySchema,
  StartVersionsBodySchema,
  StartVersionsResponseSchema,
  UpdateAdBriefBodySchema,
} from './schema.ts';
import type { AdsService, PhotoStore } from './service.ts';

const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

export function adsRoutes(service: AdsService, photoStore: PhotoStore = createStoragePhotoStore()) {
  return (
    new Elysia({ name: 'ads', prefix: '/ads' })
      .onError(({ error, set }) => {
        // Map domain errors to HTTP status codes (same pattern as projects).
        const status = (error as { status?: number }).status;
        if (
          error instanceof UnauthenticatedError ||
          error instanceof OwnershipError ||
          typeof status === 'number'
        ) {
          set.status = status ?? 500;
          return { error: (error as Error).message };
        }
        return undefined;
      })
      // --- Avatar library ---
      .post(
        '/avatars/photo',
        async ({ request, set }) => {
          await requireAuth(request.headers);
          const contentType = (request.headers.get('content-type') ?? '').split(';')[0]!.trim();
          if (!ALLOWED_PHOTO_TYPES.includes(contentType)) {
            set.status = 415;
            return { error: `unsupported content-type '${contentType}' (jpeg/png/webp only)` };
          }
          const bytes = new Uint8Array(await request.arrayBuffer());
          if (bytes.byteLength === 0 || bytes.byteLength > MAX_PHOTO_BYTES) {
            set.status = 413;
            return { error: 'photo must be between 1 byte and 10 MB' };
          }
          return photoStore.put(bytes, contentType);
        },
        {
          response: {
            200: AvatarPhotoResponseSchema,
            413: t.Object({ error: t.String() }),
            415: t.Object({ error: t.String() }),
          },
          detail: { summary: 'Upload an avatar reference photo', tags: ['ads'] },
        },
      )
      .post(
        '/avatars',
        async ({ body, request }) => {
          const caller = await requireAuth(request.headers);
          return service.createAvatar(caller, body);
        },
        {
          body: CreateAvatarBodySchema,
          response: AvatarSchema,
          detail: { summary: 'Create an avatar (pending approval)', tags: ['ads'] },
        },
      )
      .get(
        '/avatars',
        async ({ request }) => {
          const caller = await requireAuth(request.headers);
          return service.listAvatars(caller);
        },
        {
          response: AvatarListSchema,
          detail: { summary: 'List the caller’s avatars', tags: ['ads'], mcp: true },
        },
      )
      .post(
        '/avatars/:id/approve',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.setAvatarStatus(caller, params.id, 'approved');
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: AvatarSchema,
          detail: { summary: 'Approve an avatar (usable in briefs)', tags: ['ads'] },
        },
      )
      .post(
        '/avatars/:id/reject',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.setAvatarStatus(caller, params.id, 'rejected');
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: AvatarSchema,
          detail: { summary: 'Reject an avatar (blocked from briefs)', tags: ['ads'] },
        },
      )
      // --- Ad briefs ---
      .post(
        '/briefs',
        async ({ body, request }) => {
          const caller = await requireAuth(request.headers);
          return service.createBrief(caller, body);
        },
        {
          body: CreateAdBriefBodySchema,
          response: AdBriefSchema,
          detail: { summary: 'Create an ad brief (compliance lint runs on save)', tags: ['ads'] },
        },
      )
      .get(
        '/briefs',
        async ({ request }) => {
          const caller = await requireAuth(request.headers);
          return service.listBriefs(caller);
        },
        {
          response: AdBriefListSchema,
          detail: { summary: 'List the caller’s ad briefs', tags: ['ads'], mcp: true },
        },
      )
      .get(
        '/briefs/:id',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.getBrief(caller, params.id);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: AdBriefSchema,
          detail: { summary: 'Get an ad brief (owner only)', tags: ['ads'], mcp: true },
        },
      )
      .put(
        '/briefs/:id',
        async ({ params, body, request }) => {
          const caller = await requireAuth(request.headers);
          return service.updateBrief(caller, params.id, body);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          body: UpdateAdBriefBodySchema,
          response: AdBriefSchema,
          detail: { summary: 'Update an ad brief (re-runs the lint)', tags: ['ads'] },
        },
      )
      .post(
        '/briefs/:id/start',
        async ({ params, body, request }) => {
          const caller = await requireAuth(request.headers);
          return service.start(caller, params.id, body);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          body: StartVersionsBodySchema,
          response: StartVersionsResponseSchema,
          detail: {
            summary: 'Start V1/V2 production (2 projects + animation jobs)',
            tags: ['ads'],
          },
        },
      )
      .get(
        '/briefs/:id/projects',
        async ({ params, request }) => {
          const caller = await requireAuth(request.headers);
          return service.versionProjects(caller, params.id);
        },
        {
          params: t.Object({ id: t.String({ format: 'uuid' }) }),
          response: AdVersionProjectListSchema,
          detail: {
            summary: 'The brief’s V1/V2 projects with their live status',
            tags: ['ads'],
          },
        },
      )
  );
}
