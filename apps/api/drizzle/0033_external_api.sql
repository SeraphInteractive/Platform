CREATE TABLE "external_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"principal_kind" varchar(16) NOT NULL,
	"principal_id" varchar(64) NOT NULL,
	"client_id" uuid,
	"action" varchar(64) NOT NULL,
	"target_type" varchar(32),
	"target_id" varchar(64),
	"ip" varchar(64),
	"request_id" varchar(128),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "external_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_key" varchar(80) NOT NULL,
	"owner_user_id" uuid,
	"owner_client_id" uuid,
	"shot_id" uuid,
	"file_name" varchar(120) NOT NULL,
	"content_type" varchar(127) NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" varchar(64),
	"storage_key" varchar(512) NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"rejection_reason" varchar(32),
	"attached_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"principal_key" varchar(80) NOT NULL,
	"idempotency_key" varchar(64) NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"state" varchar(12) DEFAULT 'pending' NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_principal_key_unique" UNIQUE("principal_key","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "integration_api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"key_id" varchar(12) NOT NULL,
	"key_hash" varchar(64) NOT NULL,
	"label" varchar(80) NOT NULL,
	"scopes" text[] NOT NULL,
	"cidrs" text[] DEFAULT '{}' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_api_keys_key_id_unique" UNIQUE("key_id")
);
--> statement-breakpoint
CREATE TABLE "integration_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" varchar(64) NOT NULL,
	"name" varchar(120) NOT NULL,
	"owner_user_id" uuid,
	"kind" varchar(16) DEFAULT 'confidential' NOT NULL,
	"secret_hash" varchar(64),
	"jwks" jsonb,
	"redirect_uris" text[] DEFAULT '{}' NOT NULL,
	"allowed_scopes" text[] DEFAULT '{}' NOT NULL,
	"allowed_grants" text[] DEFAULT '{}' NOT NULL,
	"project_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"department_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"is_sandbox" boolean DEFAULT false NOT NULL,
	"require_if_match" boolean DEFAULT false NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_clients_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "oidc_refresh_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"client_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"scopes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "oidc_refresh_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "oidc_signing_keys" (
	"kid" varchar(32) PRIMARY KEY NOT NULL,
	"alg" varchar(8) NOT NULL,
	"public_jwk" jsonb NOT NULL,
	"private_key_encrypted" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retire_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" varchar(40) NOT NULL,
	"name" varchar(120) NOT NULL,
	"description" varchar(2000),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "scenes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"title" varchar(120),
	"description" varchar(2000),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scenes_project_number_unique" UNIQUE("project_id","number"),
	CONSTRAINT "scenes_number_positive" CHECK ("scenes"."number" > 0)
);
--> statement-breakpoint
CREATE TABLE "shot_tombstones" (
	"shot_id" uuid PRIMARY KEY NOT NULL,
	"shot_code" varchar(50) NOT NULL,
	"project_id" uuid,
	"department_id" uuid,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shot_id" uuid NOT NULL,
	"author_user_id" uuid,
	"author_client_id" uuid,
	"author_name" varchar(80) NOT NULL,
	"on_behalf_of_external_id" varchar(128),
	"on_behalf_of_name" varchar(80),
	"body" varchar(4000) NOT NULL,
	"source" varchar(16) DEFAULT 'external' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_previews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shot_id" uuid NOT NULL,
	"upload_id" uuid NOT NULL,
	"comment_id" uuid,
	"kind" varchar(16) NOT NULL,
	"file_name" varchar(120) NOT NULL,
	"content_type" varchar(127) NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" varchar(64),
	"storage_key" varchar(512) NOT NULL,
	"uploaded_by_user_id" uuid,
	"uploaded_by_client_id" uuid,
	"uploaded_by_name" varchar(80) NOT NULL,
	"on_behalf_of_external_id" varchar(128),
	"on_behalf_of_name" varchar(80),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_previews_upload_id_unique" UNIQUE("upload_id")
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subscription_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"event_type" varchar(48) NOT NULL,
	"payload" jsonb NOT NULL,
	"status" varchar(12) DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "webhook_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"url" varchar(2048) NOT NULL,
	"secret_encrypted" text NOT NULL,
	"events" text[] NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shots" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "shots" ADD COLUMN "scene_id" uuid;--> statement-breakpoint
ALTER TABLE "shots" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "external_uploads" ADD CONSTRAINT "external_uploads_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_uploads" ADD CONSTRAINT "external_uploads_owner_client_id_integration_clients_id_fk" FOREIGN KEY ("owner_client_id") REFERENCES "public"."integration_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_uploads" ADD CONSTRAINT "external_uploads_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_api_keys" ADD CONSTRAINT "integration_api_keys_client_id_integration_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."integration_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_api_keys" ADD CONSTRAINT "integration_api_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_clients" ADD CONSTRAINT "integration_clients_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oidc_refresh_tokens" ADD CONSTRAINT "oidc_refresh_tokens_client_id_integration_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."integration_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oidc_refresh_tokens" ADD CONSTRAINT "oidc_refresh_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_author_client_id_integration_clients_id_fk" FOREIGN KEY ("author_client_id") REFERENCES "public"."integration_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_previews" ADD CONSTRAINT "task_previews_shot_id_shots_id_fk" FOREIGN KEY ("shot_id") REFERENCES "public"."shots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_previews" ADD CONSTRAINT "task_previews_upload_id_external_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."external_uploads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_previews" ADD CONSTRAINT "task_previews_comment_id_task_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."task_comments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_previews" ADD CONSTRAINT "task_previews_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_previews" ADD CONSTRAINT "task_previews_uploaded_by_client_id_integration_clients_id_fk" FOREIGN KEY ("uploaded_by_client_id") REFERENCES "public"."integration_clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_subscription_id_webhook_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."webhook_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_client_id_integration_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."integration_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "external_audit_created_idx" ON "external_audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "external_audit_client_idx" ON "external_audit_log" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX "external_uploads_owner_idx" ON "external_uploads" USING btree ("owner_key","status");--> statement-breakpoint
CREATE INDEX "external_uploads_expiry_idx" ON "external_uploads" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idempotency_expiry_idx" ON "idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "integration_api_keys_client_idx" ON "integration_api_keys" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "integration_clients_owner_idx" ON "integration_clients" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "oidc_refresh_tokens_family_idx" ON "oidc_refresh_tokens" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "oidc_refresh_tokens_user_idx" ON "oidc_refresh_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "scenes_project_order_idx" ON "scenes" USING btree ("project_id","sort_order","number");--> statement-breakpoint
CREATE INDEX "shot_tombstones_deleted_idx" ON "shot_tombstones" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "task_comments_shot_idx" ON "task_comments" USING btree ("shot_id","created_at","id");--> statement-breakpoint
CREATE INDEX "task_previews_shot_idx" ON "task_previews" USING btree ("shot_id","created_at","id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "webhook_subscriptions_client_idx" ON "webhook_subscriptions" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "shots" ADD CONSTRAINT "shots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shots" ADD CONSTRAINT "shots_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shots_project_scene_idx" ON "shots" USING btree ("project_id","scene_id");--> statement-breakpoint
CREATE INDEX "shots_updated_idx" ON "shots" USING btree ("updated_at","id");--> statement-breakpoint
-- default project plus one scene per existing scene number
INSERT INTO "projects" ("slug", "name", "description") VALUES ('project-stairway', 'Project Stairway', 'Default project') ON CONFLICT ("slug") DO NOTHING;--> statement-breakpoint
UPDATE "shots" SET "project_id" = (SELECT "id" FROM "projects" WHERE "slug" = 'project-stairway') WHERE "project_id" IS NULL;--> statement-breakpoint
INSERT INTO "scenes" ("project_id", "number", "sort_order") SELECT DISTINCT "project_id", "scene_number", "scene_number" FROM "shots" WHERE "project_id" IS NOT NULL ON CONFLICT ("project_id", "number") DO NOTHING;--> statement-breakpoint
UPDATE "shots" s SET "scene_id" = sc."id" FROM "scenes" sc WHERE sc."project_id" = s."project_id" AND sc."number" = s."scene_number" AND s."scene_id" IS NULL;--> statement-breakpoint
-- shots always belong to a project and scene; the scene number stays the source of truth
CREATE FUNCTION "shots_resolve_scene"() RETURNS trigger AS $$
BEGIN
    IF NEW."project_id" IS NULL THEN
        SELECT "id" INTO NEW."project_id" FROM "projects" WHERE "slug" = 'project-stairway';
    END IF;
    IF NEW."project_id" IS NOT NULL AND (
        TG_OP = 'INSERT'
        OR NEW."scene_id" IS NULL
        OR NEW."scene_number" IS DISTINCT FROM OLD."scene_number"
        OR NEW."project_id" IS DISTINCT FROM OLD."project_id"
    ) THEN
        INSERT INTO "scenes" ("project_id", "number", "sort_order")
        VALUES (NEW."project_id", NEW."scene_number", NEW."scene_number")
        ON CONFLICT ("project_id", "number") DO NOTHING;
        SELECT "id" INTO NEW."scene_id" FROM "scenes" WHERE "project_id" = NEW."project_id" AND "number" = NEW."scene_number";
    END IF;
    RETURN NEW;
END
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "shots_resolve_scene" BEFORE INSERT OR UPDATE ON "shots" FOR EACH ROW EXECUTE FUNCTION "shots_resolve_scene"();--> statement-breakpoint
CREATE FUNCTION "shots_touch"() RETURNS trigger AS $$
BEGIN
    NEW."version" := OLD."version" + 1;
    NEW."updated_at" := now();
    RETURN NEW;
END
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "shots_touch" BEFORE UPDATE ON "shots" FOR EACH ROW EXECUTE FUNCTION "shots_touch"();--> statement-breakpoint
CREATE FUNCTION "shots_record_tombstone"() RETURNS trigger AS $$
BEGIN
    INSERT INTO "shot_tombstones" ("shot_id", "shot_code", "project_id", "department_id")
    VALUES (OLD."id", OLD."shot_code", OLD."project_id", OLD."department_id")
    ON CONFLICT ("shot_id") DO UPDATE SET "deleted_at" = now();
    RETURN OLD;
END
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "shots_record_tombstone" AFTER DELETE ON "shots" FOR EACH ROW EXECUTE FUNCTION "shots_record_tombstone"();
