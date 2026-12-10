-- remap legacy supervisor bloat specialties to clean studio specialties
UPDATE "users"
SET "specialties" = COALESCE(
    ARRAY(
        SELECT DISTINCT mapped
        FROM (
            SELECT CASE s::text
                WHEN 'modeling_and_surfacing_lead' THEN 'modeling_and_surfacing_supervisor'::"public"."user_specialty"
                WHEN 'modelling_supervisor' THEN 'modeling_and_surfacing_supervisor'::"public"."user_specialty"
                WHEN 'surfacing_lookdev_lead' THEN 'modeling_and_surfacing_supervisor'::"public"."user_specialty"
                WHEN 'layout_previs_lead' THEN 'layout_previs_supervisor'::"public"."user_specialty"
                WHEN 'lighting_and_vfx_lead' THEN 'lighting_compositing_supervisor'::"public"."user_specialty"
                WHEN 'sound_director' THEN 'sound_supervisor'::"public"."user_specialty"
                ELSE s
            END AS mapped
            FROM unnest("specialties") AS s
        ) AS t
        WHERE mapped IS NOT NULL
    ),
    '{}'::"public"."user_specialty"[]
)
WHERE "specialties" && ARRAY[
    'modeling_and_surfacing_lead',
    'modelling_supervisor',
    'surfacing_lookdev_lead',
    'layout_previs_lead',
    'lighting_and_vfx_lead',
    'sound_director'
]::"public"."user_specialty"[];--> statement-breakpoint

-- sync canonical department definitions
UPDATE "departments"
SET "supervisor_specialties" = ARRAY['art_director']::"public"."user_specialty"[],
    "contributor_specialties" = ARRAY['concept_artist', 'screenwriter']::"public"."user_specialty"[],
    "shot_types" = ARRAY['concept_art']::"public"."shot_type"[],
    "updated_at" = now()
WHERE "slug" = 'art-and-writing';--> statement-breakpoint

UPDATE "departments"
SET "supervisor_specialties" = ARRAY['modeling_and_surfacing_supervisor', 'rigging_supervisor']::"public"."user_specialty"[],
    "contributor_specialties" = ARRAY['3d_modeler', 'surface_texture_artist', 'rigger']::"public"."user_specialty"[],
    "shot_types" = ARRAY['3d_modelling', 'rigging', 'surface_texture_art']::"public"."shot_type"[],
    "updated_at" = now()
WHERE "slug" = 'assets';--> statement-breakpoint

UPDATE "departments"
SET "supervisor_specialties" = ARRAY['layout_previs_supervisor', 'animation_supervisor']::"public"."user_specialty"[],
    "contributor_specialties" = ARRAY['layout_artist', 'animator']::"public"."user_specialty"[],
    "shot_types" = ARRAY['animation']::"public"."shot_type"[],
    "updated_at" = now()
WHERE "slug" = 'animation';--> statement-breakpoint

UPDATE "departments"
SET "supervisor_specialties" = ARRAY['cfx_vfx_supervisor', 'lighting_compositing_supervisor']::"public"."user_specialty"[],
    "contributor_specialties" = ARRAY['lighting_artist', 'vfx_artist']::"public"."user_specialty"[],
    "shot_types" = ARRAY['lighting', 'vfx']::"public"."shot_type"[],
    "updated_at" = now()
WHERE "slug" = 'lighting-and-vfx';--> statement-breakpoint

UPDATE "departments"
SET "supervisor_specialties" = ARRAY['editorial_supervisor', 'sound_supervisor']::"public"."user_specialty"[],
    "contributor_specialties" = ARRAY['video_editor', 'sound_designer', 'voice_actor']::"public"."user_specialty"[],
    "shot_types" = ARRAY['video_editing', 'sound_design', 'voice_acting']::"public"."shot_type"[],
    "updated_at" = now()
WHERE "slug" = 'post-production';--> statement-breakpoint

-- seed canonical entity types
INSERT INTO "entity_types" ("id", "name", "allowed_parents") VALUES
    ('episode', 'Episode', '{}'),
    ('sequence', 'Sequence', ARRAY['episode']),
    ('shot', 'Shot', ARRAY['sequence']),
    ('character', 'Character', '{}'),
    ('prop', 'Prop', '{}'),
    ('environment', 'Environment', '{}')
ON CONFLICT ("id") DO UPDATE
SET "name" = EXCLUDED."name",
    "allowed_parents" = EXCLUDED."allowed_parents",
    "updated_at" = now();--> statement-breakpoint

-- ensure default project exists
INSERT INTO "projects" ("slug", "name", "description")
VALUES ('project-stairway', 'Project Stairway', 'Default project')
ON CONFLICT ("slug") DO NOTHING;--> statement-breakpoint

-- backfill sequence entities for existing scenes
INSERT INTO "entities" ("id", "project_id", "entity_type_id", "parent_id", "name", "description", "data", "legacy_scene_id")
SELECT
    sc."id",
    sc."project_id",
    'sequence',
    NULL,
    COALESCE(NULLIF(trim(sc."title"), ''), 'Scene ' || sc."number"),
    sc."description",
    jsonb_build_object('number', sc."number", 'sortOrder', sc."sort_order"),
    sc."id"
FROM "scenes" sc
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- backfill shot entities for existing shots
INSERT INTO "entities" ("project_id", "entity_type_id", "parent_id", "name", "description", "data")
SELECT
    s."project_id",
    'shot',
    e."id",
    s."shot_code",
    NULL,
    '{}'::jsonb
FROM "shots" s
LEFT JOIN "entities" e ON e."legacy_scene_id" = s."scene_id"
WHERE s."project_id" IS NOT NULL
  AND s."entity_id" IS NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint

UPDATE "shots" s
SET "entity_id" = e."id"
FROM "entities" e
WHERE s."entity_id" IS NULL
  AND e."project_id" = s."project_id"
  AND e."entity_type_id" = 'shot'
  AND e."name" = s."shot_code";--> statement-breakpoint

-- entity ETag & tombstone triggers
CREATE FUNCTION "entities_touch"() RETURNS trigger AS $$
BEGIN
    NEW."version" := OLD."version" + 1;
    NEW."updated_at" := now();
    RETURN NEW;
END
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "entities_touch" BEFORE UPDATE ON "entities" FOR EACH ROW EXECUTE FUNCTION "entities_touch"();--> statement-breakpoint

CREATE FUNCTION "entities_record_tombstone"() RETURNS trigger AS $$
BEGIN
    INSERT INTO "entity_tombstones" ("entity_id", "project_id", "entity_type_id", "name")
    VALUES (OLD."id", OLD."project_id", OLD."entity_type_id", OLD."name")
    ON CONFLICT ("entity_id") DO UPDATE SET "deleted_at" = now();
    RETURN OLD;
END
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "entities_record_tombstone" AFTER DELETE ON "entities" FOR EACH ROW EXECUTE FUNCTION "entities_record_tombstone"();--> statement-breakpoint

-- keep sequence entities synchronized with scenes
CREATE FUNCTION "scenes_sync_entity"() RETURNS trigger AS $$
DECLARE
    target_name text;
BEGIN
    target_name := COALESCE(NULLIF(trim(NEW."title"), ''), 'Scene ' || NEW."number");
    INSERT INTO "entities" ("id", "project_id", "entity_type_id", "parent_id", "name", "description", "data", "legacy_scene_id")
    VALUES (
        NEW."id",
        NEW."project_id",
        'sequence',
        NULL,
        target_name,
        NEW."description",
        jsonb_build_object('number', NEW."number", 'sortOrder', NEW."sort_order"),
        NEW."id"
    )
    ON CONFLICT ("legacy_scene_id") DO UPDATE
    SET "name" = EXCLUDED."name",
        "description" = EXCLUDED."description",
        "data" = EXCLUDED."data",
        "updated_at" = now();
    RETURN NEW;
EXCEPTION WHEN unique_violation THEN
    RETURN NEW;
END
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "scenes_sync_entity" AFTER INSERT OR UPDATE ON "scenes" FOR EACH ROW EXECUTE FUNCTION "scenes_sync_entity"();--> statement-breakpoint

-- update shots_resolve_scene so non-scene asset tasks stay scene-free while grab-box shots auto-resolve sequence & shot entities
DROP TRIGGER IF EXISTS "shots_resolve_scene" ON "shots";--> statement-breakpoint
DROP FUNCTION IF EXISTS "shots_resolve_scene"();--> statement-breakpoint
CREATE FUNCTION "shots_resolve_scene"() RETURNS trigger AS $$
DECLARE
    seq_entity_id uuid;
    shot_entity_id uuid;
BEGIN
    IF NEW."project_id" IS NULL AND NEW."entity_id" IS NOT NULL THEN
        SELECT "project_id" INTO NEW."project_id" FROM "entities" WHERE "id" = NEW."entity_id";
    END IF;
    IF NEW."project_id" IS NULL THEN
        SELECT "id" INTO NEW."project_id" FROM "projects" WHERE "slug" = 'project-stairway';
    END IF;
    IF NEW."project_id" IS NOT NULL AND NEW."scene_number" IS NOT NULL AND (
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
    IF NEW."project_id" IS NOT NULL AND NEW."entity_id" IS NULL THEN
        IF NEW."scene_id" IS NOT NULL THEN
            SELECT "id" INTO seq_entity_id FROM "entities" WHERE "legacy_scene_id" = NEW."scene_id";
        END IF;
        INSERT INTO "entities" ("project_id", "entity_type_id", "parent_id", "name", "description", "data")
        VALUES (NEW."project_id", 'shot', seq_entity_id, NEW."shot_code", NULL, '{}'::jsonb)
        ON CONFLICT DO NOTHING;
        IF seq_entity_id IS NULL THEN
            SELECT "id" INTO shot_entity_id
            FROM "entities"
            WHERE "project_id" = NEW."project_id" AND "entity_type_id" = 'shot' AND "parent_id" IS NULL AND "name" = NEW."shot_code"
            LIMIT 1;
        ELSE
            SELECT "id" INTO shot_entity_id
            FROM "entities"
            WHERE "project_id" = NEW."project_id" AND "entity_type_id" = 'shot' AND "parent_id" = seq_entity_id AND "name" = NEW."shot_code"
            LIMIT 1;
        END IF;
        NEW."entity_id" := shot_entity_id;
    END IF;
    RETURN NEW;
END
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "shots_resolve_scene" BEFORE INSERT OR UPDATE ON "shots" FOR EACH ROW EXECUTE FUNCTION "shots_resolve_scene"();