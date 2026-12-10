UPDATE "entities" AS child
SET "parent_id" = NULL
FROM "entities" AS parent
WHERE child."parent_id" = parent."id"
  AND parent."entity_type_id" = 'episode';--> statement-breakpoint

UPDATE "shots" AS s
SET "entity_id" = NULL
FROM "entities" AS e
WHERE s."entity_id" = e."id"
  AND e."entity_type_id" = 'episode';--> statement-breakpoint

DELETE FROM "entities"
WHERE "entity_type_id" = 'episode';--> statement-breakpoint

DELETE FROM "entity_tombstones"
WHERE "entity_type_id" = 'episode';--> statement-breakpoint

UPDATE "entity_types"
SET "allowed_parents" = '{}',
    "updated_at" = now()
WHERE "id" = 'sequence';--> statement-breakpoint

DELETE FROM "entity_types"
WHERE "id" = 'episode';
