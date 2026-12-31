ALTER TABLE "creatives" ADD COLUMN "path" text;--> statement-breakpoint
ALTER TABLE "creatives" ADD COLUMN "mime_type" text;--> statement-breakpoint
ALTER TABLE "creatives" ADD COLUMN "original_name" text;--> statement-breakpoint
ALTER TABLE "creatives" ADD COLUMN "size_bytes" integer;--> statement-breakpoint
ALTER TABLE "creatives" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "creatives" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "creatives" ADD CONSTRAINT "creatives_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;