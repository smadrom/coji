ALTER TABLE "ad_briefs" ADD COLUMN "render_overlays" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "avatars" ADD COLUMN "image_refs" jsonb;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "avatar_action" text;