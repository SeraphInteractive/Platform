ALTER TABLE "access_tokens" ADD COLUMN "scope" varchar(24) DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_checkpoints" ADD COLUMN "upload_request_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_checkpoints" ADD COLUMN "new_bytes" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_checkpoints" ADD CONSTRAINT "workspace_checkpoints_upload_request_id_workspace_upload_requests_id_fk" FOREIGN KEY ("upload_request_id") REFERENCES "public"."workspace_upload_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_checkpoints_author_idx" ON "workspace_checkpoints" USING btree ("author_id","created_at" DESC NULLS LAST);