CREATE TABLE "workspace_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"direct_upload_limit_bytes" bigint DEFAULT 26214400 NOT NULL,
	"hard_max_file_bytes" bigint DEFAULT 2147483648 NOT NULL,
	"required_blender_version" varchar(16),
	"enforce_link_checks" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_settings_singleton" CHECK ("workspace_settings"."id" = 1),
	CONSTRAINT "workspace_settings_direct_limit_min" CHECK ("workspace_settings"."direct_upload_limit_bytes" >= 1048576),
	CONSTRAINT "workspace_settings_hard_limit_min" CHECK ("workspace_settings"."hard_max_file_bytes" >= 1048576)
);
--> statement-breakpoint
CREATE TABLE "workspace_user_policies" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"is_frozen" boolean DEFAULT false NOT NULL,
	"write_assets_access" varchar(16) DEFAULT 'inherit' NOT NULL,
	"bypass_approval_access" varchar(16) DEFAULT 'inherit' NOT NULL,
	"read_all_depts_access" varchar(16) DEFAULT 'inherit' NOT NULL,
	"direct_upload_limit_bytes" bigint,
	"hard_max_file_bytes" bigint,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_user_policies_direct_limit_min" CHECK ("workspace_user_policies"."direct_upload_limit_bytes" IS NULL OR "workspace_user_policies"."direct_upload_limit_bytes" >= 1048576),
	CONSTRAINT "workspace_user_policies_hard_limit_min" CHECK ("workspace_user_policies"."hard_max_file_bytes" IS NULL OR "workspace_user_policies"."hard_max_file_bytes" >= 1048576)
);
--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "workspace_direct_upload_limit_bytes" bigint;--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "workspace_hard_max_file_bytes" bigint;--> statement-breakpoint
ALTER TABLE "departments" ADD COLUMN "contributors_can_read_peer_wip" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_objects" ADD COLUMN "sha_verified" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_user_policies" ADD CONSTRAINT "workspace_user_policies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_user_policies" ADD CONSTRAINT "workspace_user_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;