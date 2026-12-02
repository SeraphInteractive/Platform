CREATE TABLE "workspace_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" uuid,
	"department_slug" varchar(64),
	"shot_id" uuid,
	"message" varchar(500) NOT NULL,
	"files" jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_entries" (
	"path" varchar(512) PRIMARY KEY NOT NULL,
	"root_kind" varchar(16) NOT NULL,
	"department_slug" varchar(64),
	"shot_id" uuid,
	"object_sha256" varchar(64) NOT NULL,
	"size_bytes" bigint NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_objects" (
	"sha256" varchar(64) PRIMARY KEY NOT NULL,
	"size_bytes" bigint NOT NULL,
	"content_type" varchar(255) NOT NULL,
	"storage_key" varchar(512) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_objects_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
CREATE TABLE "workspace_upload_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_id" uuid NOT NULL,
	"department_slug" varchar(64) NOT NULL,
	"shot_id" uuid,
	"total_bytes" bigint NOT NULL,
	"note" varchar(500),
	"manifest" jsonb NOT NULL,
	"status" varchar(24) DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" varchar(500),
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "submissions" ALTER COLUMN "video_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "checkpoint_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_checkpoints" ADD CONSTRAINT "workspace_checkpoints_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_checkpoints" ADD CONSTRAINT "workspace_checkpoints_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_entries" ADD CONSTRAINT "workspace_entries_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_entries" ADD CONSTRAINT "workspace_entries_object_sha256_workspace_objects_sha256_fk" FOREIGN KEY ("object_sha256") REFERENCES "public"."workspace_objects"("sha256") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_entries" ADD CONSTRAINT "workspace_entries_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_objects" ADD CONSTRAINT "workspace_objects_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_upload_requests" ADD CONSTRAINT "workspace_upload_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_upload_requests" ADD CONSTRAINT "workspace_upload_requests_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_upload_requests" ADD CONSTRAINT "workspace_upload_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_checkpoints_shot_idx" ON "workspace_checkpoints" USING btree ("shot_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workspace_checkpoints_created_idx" ON "workspace_checkpoints" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workspace_entries_root_dept_idx" ON "workspace_entries" USING btree ("root_kind","department_slug");--> statement-breakpoint
CREATE INDEX "workspace_entries_shot_idx" ON "workspace_entries" USING btree ("shot_id");--> statement-breakpoint
CREATE INDEX "workspace_entries_updated_idx" ON "workspace_entries" USING btree ("updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workspace_upload_requests_requester_idx" ON "workspace_upload_requests" USING btree ("requester_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workspace_upload_requests_status_idx" ON "workspace_upload_requests" USING btree ("status","department_slug");--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_checkpoint_id_workspace_checkpoints_id_fk" FOREIGN KEY ("checkpoint_id") REFERENCES "public"."workspace_checkpoints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_has_deliverable" CHECK ("submissions"."video_key" IS NOT NULL OR "submissions"."blend_key" IS NOT NULL OR "submissions"."checkpoint_id" IS NOT NULL);