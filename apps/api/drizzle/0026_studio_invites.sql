CREATE TYPE "public"."studio_invite_status" AS ENUM('pending', 'accepted');--> statement-breakpoint
CREATE TABLE "studio_invites" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"screenplay_id" uuid,
	"target" varchar(100) NOT NULL,
	"target_user_id" uuid,
	"discord_id" varchar(100) NOT NULL,
	"username" varchar(100) NOT NULL,
	"avatar_url" varchar(512),
	"invited_by" varchar(100) NOT NULL,
	"role" "screenplay_role" DEFAULT 'editor' NOT NULL,
	"status" "studio_invite_status" DEFAULT 'pending' NOT NULL,
	"script_title" varchar(200),
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accepted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "studio_invites" ADD CONSTRAINT "studio_invites_screenplay_id_screenplays_id_fk" FOREIGN KEY ("screenplay_id") REFERENCES "public"."screenplays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_invites" ADD CONSTRAINT "studio_invites_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "studio_invites_screenplay_id_idx" ON "studio_invites" USING btree ("screenplay_id");--> statement-breakpoint
CREATE INDEX "studio_invites_target_idx" ON "studio_invites" USING btree ("target");--> statement-breakpoint
CREATE INDEX "studio_invites_discord_id_idx" ON "studio_invites" USING btree ("discord_id");--> statement-breakpoint
CREATE INDEX "studio_invites_invited_at_idx" ON "studio_invites" USING btree ("invited_at");