CREATE TABLE "dispute_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dispute_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"status" text NOT NULL,
	"comment" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "thread_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"last_read_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "metric_points" ADD COLUMN "campaign_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "path" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "amount" numeric(10, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "current_period_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "job_id" uuid;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "contract_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "provider_reference" text;--> statement-breakpoint
ALTER TABLE "dispute_events" ADD CONSTRAINT "dispute_events_dispute_id_disputes_id_fk" FOREIGN KEY ("dispute_id") REFERENCES "public"."disputes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispute_events" ADD CONSTRAINT "dispute_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_participants" ADD CONSTRAINT "thread_participants_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "thread_participants" ADD CONSTRAINT "thread_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dispute_events_dispute_id_idx" ON "dispute_events" USING btree ("dispute_id");--> statement-breakpoint
CREATE UNIQUE INDEX "thread_participants_thread_user_unique" ON "thread_participants" USING btree ("thread_id","user_id");--> statement-breakpoint
ALTER TABLE "metric_points" ADD CONSTRAINT "metric_points_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_job_id_job_briefs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job_briefs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_user_read_at_idx" ON "notifications" USING btree ("user_id","read_at");--> statement-breakpoint
UPDATE "transactions" SET "provider_reference" = 'sandbox_hold_' || "contract_id"::text WHERE "type" = 'escrow_hold' AND "provider_reference" IS NULL AND "contract_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_provider_reference_uidx" ON "transactions" USING btree ("provider_reference");--> statement-breakpoint
CREATE INDEX "transactions_workspace_id_idx" ON "transactions" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "transactions_contract_id_idx" ON "transactions" USING btree ("contract_id");
UPDATE "subscriptions" SET "amount" = CASE "plan"::text WHEN 'starter' THEN 49 WHEN 'growth' THEN 149 WHEN 'scale' THEN 399 ELSE 0 END WHERE "amount" = 0;--> statement-breakpoint
UPDATE "subscriptions" SET "current_period_ends_at" = "created_at" + interval '14 days' WHERE "current_period_ends_at" IS NULL AND "status" = 'trialing';--> statement-breakpoint
UPDATE "notifications" SET "read_at" = "created_at" WHERE "read" = true AND "read_at" IS NULL;--> statement-breakpoint
