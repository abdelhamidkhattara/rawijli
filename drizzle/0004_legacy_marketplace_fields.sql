ALTER TABLE "contracts" ADD COLUMN "terms" text;--> statement-breakpoint
ALTER TABLE "direct_messages" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "disputes" ADD COLUMN "resolution" text;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN "attachments" jsonb;--> statement-breakpoint
ALTER TABLE "proposals" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_job_id_job_briefs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job_briefs"("id") ON DELETE no action ON UPDATE no action;