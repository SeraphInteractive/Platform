ALTER TYPE "public"."user_role" ADD VALUE 'external_developer';--> statement-breakpoint
ALTER TABLE "workspace_checkpoints" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_entries" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_objects" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_settings" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_upload_requests" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_user_policies" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "workspace_checkpoints" CASCADE;--> statement-breakpoint
DROP TABLE "workspace_entries" CASCADE;--> statement-breakpoint
DROP TABLE "workspace_objects" CASCADE;--> statement-breakpoint
DROP TABLE "workspace_settings" CASCADE;--> statement-breakpoint
DROP TABLE "workspace_upload_requests" CASCADE;--> statement-breakpoint
DROP TABLE "workspace_user_policies" CASCADE;--> statement-breakpoint
ALTER TABLE "submissions" DROP CONSTRAINT "submissions_has_deliverable";--> statement-breakpoint
-- add-on tokens must not survive as full-access tokens once the scope column is gone
DELETE FROM "access_tokens" WHERE "scope" <> 'full';--> statement-breakpoint
ALTER TABLE "access_tokens" DROP COLUMN "scope";--> statement-breakpoint
ALTER TABLE "departments" DROP COLUMN "workspace_direct_upload_limit_bytes";--> statement-breakpoint
ALTER TABLE "departments" DROP COLUMN "workspace_hard_max_file_bytes";--> statement-breakpoint
ALTER TABLE "departments" DROP COLUMN "contributors_can_read_peer_wip";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "checkpoint_id";--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_has_deliverable" CHECK ("submissions"."video_key" IS NOT NULL OR "submissions"."blend_key" IS NOT NULL) NOT VALID;