ALTER TABLE "freelancer_packages" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "freelancer_portfolio_items" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "freelancer_portfolio_items" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "job_briefs" ADD COLUMN "attachments" jsonb;--> statement-breakpoint
ALTER TABLE "metric_points" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "approvals_status_idx" ON "approvals" USING btree ("status");--> statement-breakpoint
CREATE INDEX "audit_logs_workspace_created_idx" ON "audit_logs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "calendar_items_workspace_date_status_idx" ON "calendar_items" USING btree ("workspace_id","date","status");--> statement-breakpoint
CREATE INDEX "campaigns_status_idx" ON "campaigns" USING btree ("status");--> statement-breakpoint
CREATE INDEX "campaigns_workspace_platform_status_idx" ON "campaigns" USING btree ("workspace_id","platform","status");--> statement-breakpoint
CREATE UNIQUE INDEX "deliverable_versions_deliverable_version_uidx" ON "deliverable_versions" USING btree ("deliverable_id","version");--> statement-breakpoint
CREATE INDEX "direct_messages_thread_created_idx" ON "direct_messages" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "freelancer_profiles_vetting_idx" ON "freelancer_profiles" USING btree ("vetting");--> statement-breakpoint
CREATE INDEX "job_briefs_status_idx" ON "job_briefs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "users_role_idx" ON "users" USING btree ("role");--> statement-breakpoint
CREATE INDEX "users_status_idx" ON "users" USING btree ("status");