ALTER TYPE "public"."approval_type" ADD VALUE 'campaign_edit' BEFORE 'budget_change';--> statement-breakpoint
ALTER TYPE "public"."calendar_status" ADD VALUE 'failed';--> statement-breakpoint
ALTER TYPE "public"."calendar_status" ADD VALUE 'cancelled';--> statement-breakpoint
ALTER TYPE "public"."campaign_status" ADD VALUE 'archived';--> statement-breakpoint
CREATE TABLE "publishing_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"calendar_item_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_sets" ADD COLUMN "revenue" numeric(12, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_sets" ADD COLUMN "impressions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_sets" ADD COLUMN "clicks" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_sets" ADD COLUMN "conversions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ads" ADD COLUMN "creative_id" uuid;--> statement-breakpoint
ALTER TABLE "ads" ADD COLUMN "revenue" numeric(12, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "ads" ADD COLUMN "impressions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ads" ADD COLUMN "clicks" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ads" ADD COLUMN "conversions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "created_by_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "decided_by_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "before_payload" jsonb;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "after_payload" jsonb;--> statement-breakpoint
ALTER TABLE "calendar_items" ADD COLUMN "creative_id" uuid;--> statement-breakpoint
ALTER TABLE "calendar_items" ADD COLUMN "timezone" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_items" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_items" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "lifetime_budget" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "starts_at" date;--> statement-breakpoint
ALTER TABLE "campaigns" ADD COLUMN "ends_at" date;--> statement-breakpoint
UPDATE "calendar_items" SET "timezone" = COALESCE((SELECT "timezone" FROM "workspaces" WHERE "id" = "calendar_items"."workspace_id"), 'UTC') WHERE "timezone" = 'UTC';--> statement-breakpoint
UPDATE "approvals" SET "decided_at" = "updated_at" WHERE "decided_at" IS NULL AND "status" <> 'pending';--> statement-breakpoint
UPDATE "users" SET "workspace_id" = NULL WHERE "workspace_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "workspaces" WHERE "id" = "users"."workspace_id");--> statement-breakpoint
UPDATE "users" SET "freelancer_profile_id" = NULL WHERE "freelancer_profile_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "freelancer_profiles" WHERE "id" = "users"."freelancer_profile_id");--> statement-breakpointALTER TABLE "publishing_attempts" ADD CONSTRAINT "publishing_attempts_calendar_item_id_calendar_items_id_fk" FOREIGN KEY ("calendar_item_id") REFERENCES "public"."calendar_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "publishing_attempts_idempotency_key_unique" ON "publishing_attempts" USING btree ("idempotency_key");--> statement-breakpoint
ALTER TABLE "ads" ADD CONSTRAINT "ads_creative_id_creatives_id_fk" FOREIGN KEY ("creative_id") REFERENCES "public"."creatives"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decided_by_id_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_items" ADD CONSTRAINT "calendar_items_creative_id_creatives_id_fk" FOREIGN KEY ("creative_id") REFERENCES "public"."creatives"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_freelancer_profile_id_freelancer_profiles_id_fk" FOREIGN KEY ("freelancer_profile_id") REFERENCES "public"."freelancer_profiles"("id") ON DELETE set null ON UPDATE no action;