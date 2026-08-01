CREATE TYPE "public"."ad_brief_status" AS ENUM('draft', 'lint_failed', 'ready', 'in_production', 'done');--> statement-breakpoint
CREATE TYPE "public"."ad_platform" AS ENUM('applovin', 'google');--> statement-breakpoint
CREATE TYPE "public"."avatar_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TABLE "ad_briefs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"platform" "ad_platform" NOT NULL,
	"balance_cents" integer NOT NULL,
	"length_seconds" integer DEFAULT 59 NOT NULL,
	"end_card_slogan" text NOT NULL,
	"end_card_icon_ref" text,
	"music_ref" text,
	"disclaimer_text" text DEFAULT 'Earnings are not guaranteed. Results may vary.' NOT NULL,
	"beats" jsonb NOT NULL,
	"lint_violations" jsonb,
	"status" "ad_brief_status" DEFAULT 'draft' NOT NULL,
	"avatar_v1_id" uuid,
	"avatar_v2_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "avatars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"image_ref" text NOT NULL,
	"voice_id" text NOT NULL,
	"locale" text DEFAULT 'en-US' NOT NULL,
	"gender" text DEFAULT 'female' NOT NULL,
	"status" "avatar_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "ad_brief_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "version_label" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "avatar_id" uuid;--> statement-breakpoint
ALTER TABLE "ad_briefs" ADD CONSTRAINT "ad_briefs_avatar_v1_id_avatars_id_fk" FOREIGN KEY ("avatar_v1_id") REFERENCES "public"."avatars"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_briefs" ADD CONSTRAINT "ad_briefs_avatar_v2_id_avatars_id_fk" FOREIGN KEY ("avatar_v2_id") REFERENCES "public"."avatars"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_briefs_user_id_idx" ON "ad_briefs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "avatars_user_id_idx" ON "avatars" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_ad_brief_id_ad_briefs_id_fk" FOREIGN KEY ("ad_brief_id") REFERENCES "public"."ad_briefs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_avatar_id_avatars_id_fk" FOREIGN KEY ("avatar_id") REFERENCES "public"."avatars"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "projects_ad_brief_id_idx" ON "projects" USING btree ("ad_brief_id");