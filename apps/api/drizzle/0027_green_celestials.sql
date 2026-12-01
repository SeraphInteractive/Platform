CREATE TABLE "clustta_permissions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"all_departments" boolean,
	"departments" text[],
	"browse_department" boolean,
	"soft_lock_exempt" boolean,
	"capabilities" jsonb,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "clustta_checkpoint_id" varchar(64);--> statement-breakpoint
ALTER TABLE "clustta_permissions" ADD CONSTRAINT "clustta_permissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clustta_permissions" ADD CONSTRAINT "clustta_permissions_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;