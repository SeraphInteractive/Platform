ALTER TYPE "public"."user_specialty" ADD VALUE 'modeling_and_surfacing_supervisor';--> statement-breakpoint
ALTER TYPE "public"."user_specialty" ADD VALUE 'layout_previs_supervisor';--> statement-breakpoint
ALTER TYPE "public"."user_specialty" ADD VALUE 'sound_supervisor';--> statement-breakpoint
CREATE TABLE "entities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"entity_type_id" varchar(32) NOT NULL,
	"parent_id" uuid,
	"name" varchar(160) NOT NULL,
	"description" varchar(5000),
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"legacy_scene_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entities_legacy_scene_id_unique" UNIQUE("legacy_scene_id")
);
--> statement-breakpoint
CREATE TABLE "entity_tombstones" (
	"entity_id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid,
	"entity_type_id" varchar(32),
	"name" varchar(160) NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "entity_types" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"name" varchar(64) NOT NULL,
	"allowed_parents" text[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_user_permission_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"updated_by" uuid,
	"all_departments" boolean,
	"browse_department" boolean,
	"soft_lock_exempt" boolean,
	"can_download" boolean,
	"can_upload" boolean,
	"can_manage_dependencies" boolean,
	"can_create_assets" boolean,
	"can_manage_tags" boolean,
	"can_assign_assets" boolean,
	"can_set_review_status" boolean,
	"can_delete" boolean,
	"grant_departments" text[] DEFAULT '{}' NOT NULL,
	"deny_departments" text[] DEFAULT '{}' NOT NULL,
	"grant_collection_ids" text[] DEFAULT '{}' NOT NULL,
	"deny_collection_ids" text[] DEFAULT '{}' NOT NULL,
	"grant_asset_ids" text[] DEFAULT '{}' NOT NULL,
	"deny_asset_ids" text[] DEFAULT '{}' NOT NULL,
	"notes" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_user_perm_overrides_unique" UNIQUE("project_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "shots" DROP CONSTRAINT "shots_scene_number_positive";--> statement-breakpoint
ALTER TABLE "shots" ALTER COLUMN "scene_number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shots" ADD COLUMN "entity_id" uuid;--> statement-breakpoint
ALTER TABLE "shots" ADD COLUMN "starter_file_key" varchar(512);--> statement-breakpoint
ALTER TABLE "shots" ADD COLUMN "starter_file_name" varchar(255);--> statement-breakpoint
ALTER TABLE "entities" ADD CONSTRAINT "entities_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entities" ADD CONSTRAINT "entities_entity_type_id_entity_types_id_fk" FOREIGN KEY ("entity_type_id") REFERENCES "public"."entity_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entities" ADD CONSTRAINT "entities_parent_id_entities_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."entities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entities" ADD CONSTRAINT "entities_legacy_scene_id_scenes_id_fk" FOREIGN KEY ("legacy_scene_id") REFERENCES "public"."scenes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_user_permission_overrides" ADD CONSTRAINT "project_user_permission_overrides_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_user_permission_overrides" ADD CONSTRAINT "project_user_permission_overrides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_user_permission_overrides" ADD CONSTRAINT "project_user_permission_overrides_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "entities_project_type_idx" ON "entities" USING btree ("project_id","entity_type_id");--> statement-breakpoint
CREATE INDEX "entities_parent_idx" ON "entities" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "entities_updated_idx" ON "entities" USING btree ("updated_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "entities_root_unique_idx" ON "entities" USING btree ("project_id","entity_type_id","name") WHERE "entities"."parent_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "entities_child_unique_idx" ON "entities" USING btree ("project_id","entity_type_id","parent_id","name") WHERE "entities"."parent_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "entity_tombstones_deleted_idx" ON "entity_tombstones" USING btree ("deleted_at");--> statement-breakpoint
CREATE INDEX "project_user_perm_overrides_project_idx" ON "project_user_permission_overrides" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_user_perm_overrides_user_idx" ON "project_user_permission_overrides" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "shots" ADD CONSTRAINT "shots_entity_id_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."entities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shots_entity_idx" ON "shots" USING btree ("entity_id");--> statement-breakpoint
ALTER TABLE "shots" ADD CONSTRAINT "shots_scene_number_positive" CHECK ("shots"."scene_number" IS NULL OR "shots"."scene_number" > 0);