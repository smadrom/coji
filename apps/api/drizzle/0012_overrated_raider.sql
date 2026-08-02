CREATE TYPE "public"."ui_template_kind" AS ENUM('balance', 'paypal');--> statement-breakpoint
CREATE TABLE "ui_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "ui_template_kind" NOT NULL,
	"image_ref" text NOT NULL,
	"text_region" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ui_templates_kind_unique" UNIQUE("kind")
);
