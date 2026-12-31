CREATE TABLE "ai_credit_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid,
	"actor_id" uuid,
	"type" text NOT NULL,
	"delta" integer NOT NULL,
	"limit_delta" integer DEFAULT 0 NOT NULL,
	"used_after" integer NOT NULL,
	"limit_after" integer NOT NULL,
	"reason" text NOT NULL,
	"provider" text,
	"reference_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "creatives" ADD COLUMN "aspect_ratio" text DEFAULT '4:5' NOT NULL;--> statement-breakpoint
ALTER TABLE "creatives" ADD COLUMN "processing_status" text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_credit_transactions" ADD CONSTRAINT "ai_credit_transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_credit_transactions" ADD CONSTRAINT "ai_credit_transactions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_credit_transactions" ADD CONSTRAINT "ai_credit_transactions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_credit_tx_user_created_idx" ON "ai_credit_transactions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_credit_tx_workspace_created_idx" ON "ai_credit_transactions" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_credit_tx_type_idx" ON "ai_credit_transactions" USING btree ("type");--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_messages_workspace_user_created_idx" ON "chat_messages" USING btree ("workspace_id","user_id","created_at");