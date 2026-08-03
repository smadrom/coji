/**
 * Ad production (GCO ad-mode): fan out a `ready` brief into the two version
 * projects (V1/V2 — same VO, different avatars).
 *
 * Per version, in ONE transaction: a project created DIRECTLY in `composing`
 * (image stage + preview gate don't apply — the avatar is already approved;
 * the FSM is untouched: initial status is set at insert, no transition), K
 * `completed` frames (the avatar's angle variants: the primary `imageRef` plus
 * any extra `imageRefs`; K=1 when the avatar has a single angle), and N clips
 * from the beats (script = voLine, order_idx = sorted position, frame = variant
 * `i % K` so adjacent beats never share an angle for K≥2, avatar_action = the
 * beat's avatarAction → the animation provider's per-clip prompt). Then the
 * EXISTING `enqueueAnimation` places the per-clip holds + jobs (idempotent on
 * the job set, so a re-start after a top-up is safe and never double-charges).
 *
 * projects.voice_id = avatar.voice_id — the voice is LOCKED for every clip of
 * every version (fixes the "accent switches mid-video" defect class).
 */
import { and, eq } from 'drizzle-orm';
import { db as defaultDb } from '../../db/index.ts';
import { clips, frames, projects } from '../../db/tables.ts';
import { balance } from '../credits/ledger.ts';
import { unitPrice } from '../credits/stage-prices.ts';
import { enqueueAnimation } from '../projects/animation-stage.ts';
import { InsufficientCreditsError } from '../projects/image-stage.ts';
import type { AdProductionPort } from './service.ts';

// biome-ignore lint/suspicious/noExplicitAny: structural surface over Drizzle's db/tx
type AnyDb = any;

export function createDbAdProduction(db: AnyDb = defaultDb): AdProductionPort {
  return {
    async startVersions({ caller, brief, avatars }) {
      const sortedBeats = [...brief.beats].sort((a, b) => a.idx - b.idx);

      // Pre-flight the WHOLE cost (2 versions × N beats × per_clip) before any
      // row is created, so an insufficient balance creates nothing.
      const perClip = await unitPrice(db, 'animation');
      const total = perClip * sortedBeats.length * 2;
      const available = await db.transaction((tx: AnyDb) => balance(tx, caller.userId));
      if (available < total) throw new InsufficientCreditsError(total, available);

      const out: Partial<Record<'projectV1Id' | 'projectV2Id', string>> = {};
      for (const [versionLabel, avatar] of [
        ['V1', avatars.v1],
        ['V2', avatars.v2],
      ] as const) {
        // Idempotent: reuse an already-created project for (brief, version).
        const existing = await db
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.adBriefId, brief.id), eq(projects.versionLabel, versionLabel)))
          .limit(1);

        let projectId = existing[0]?.id as string | undefined;
        if (!projectId) {
          // `as string`: db is AnyDb, so the transaction resolves to `any` and
          // would not narrow projectId past `string | undefined` for the
          // enqueueAnimation call below.
          projectId = (await db.transaction(async (tx: AnyDb) => {
            const [project] = await tx
              .insert(projects)
              .values({
                userId: caller.userId,
                prompt: brief.title,
                status: 'composing',
                audioMode: 'tts',
                script: sortedBeats.map((b) => b.voLine).join('\n'),
                voiceId: avatar.voiceId,
                locale: avatar.locale,
                gender: avatar.gender,
                adBriefId: brief.id,
                versionLabel,
                avatarId: avatar.id,
              })
              .returning();
            // Angle variants: the primary photo is index 0, extras follow. One
            // completed frame per variant; clips alternate variants (i % K) so
            // adjacent beats never share an angle for K≥2 (visual attention).
            const variants = [avatar.imageRef, ...(avatar.imageRefs ?? [])];
            const frameRows = await tx
              .insert(frames)
              .values(
                variants.map((variant, idx) => ({
                  projectId: project.id,
                  idx,
                  imageRef: variant,
                  caption: `${avatar.name} angle ${idx}`,
                  status: 'completed' as const,
                })),
              )
              .returning();
            const frameByIdx = new Map<number, string>(
              frameRows.map((f: { id: string; idx: number }) => [f.idx, f.id]),
            );
            await tx.insert(clips).values(
              sortedBeats.map((beat, orderIdx) => ({
                frameId: frameByIdx.get(orderIdx % variants.length) as string,
                script: beat.voLine,
                orderIdx,
                avatarAction: beat.avatarAction,
                status: 'pending' as const,
                attempt: 0,
              })),
            );
            return project.id as string;
          })) as string;
        }

        // Places the per-clip holds + jobs; idempotent (already_enqueued) when
        // jobs exist, so re-start after a top-up is safe.
        await enqueueAnimation(db, { caller, projectId });

        if (versionLabel === 'V1') out.projectV1Id = projectId;
        else out.projectV2Id = projectId;
      }

      return {
        projectV1Id: out.projectV1Id as string,
        projectV2Id: out.projectV2Id as string,
      };
    },

    async versionProjects(briefId) {
      const rows = await db
        .select({ id: projects.id, versionLabel: projects.versionLabel, status: projects.status })
        .from(projects)
        .where(eq(projects.adBriefId, briefId))
        // Stable display order on the brief page: V1 before V2.
        .orderBy(projects.versionLabel);
      return rows.map((r: { id: string; versionLabel: string | null; status: string }) => ({
        projectId: r.id,
        versionLabel: r.versionLabel ?? '',
        status: r.status,
      }));
    },
  };
}
