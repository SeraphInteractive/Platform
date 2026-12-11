import { randomBytes } from "node:crypto";
import { shotTypeToDepartment } from "@platform/contracts";
import { and, eq, gte, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import {
    BadRequestError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    UnprocessableError
} from "../../Common/Errors/ApplicationError.js";
import { DifficultyTier, type ShotType } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import { isUniqueViolation, type Database } from "../../Infrastructure/Database/Database.js";
import {
    departments,
    entities,
    entityTombstones,
    entityTypes,
    projects,
    scenes,
    shots,
    type EntityRecord,
    type EntityTypeRecord
} from "../../Infrastructure/Database/Schema.js";
import { NotificationType, shotReferenceOf } from "../../Infrastructure/Notifications/Notification.js";
import type { CursorCodec } from "./Cursor.js";
import type { ExternalEventTap } from "./ExternalEventTap.js";
import { assertProjectVisible, visibleShotsFilter } from "./ExternalGuards.js";
import { escapeLike, type Paged } from "./ExternalHttp.js";
import type { ExternalPresenter, TaskView } from "./ExternalPresenter.js";
import { countsByShotColumn, emptyTaskCounts, totalTaskCounts, type TaskCounts } from "./ExternalTaskStatus.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";
import type { WebhooksService } from "./WebhooksService.js";

export interface EntityParentSummary {
    readonly id: string;
    readonly type: string;
    readonly name: string;
}

export interface EntityView {
    id: string;
    projectId: string;
    type: string;
    name: string;
    parentId: string | null;
    parent?: EntityParentSummary | null;
    description: string | null;
    data: Record<string, unknown>;
    taskCount: number;
    taskCounts: TaskCounts;
    version: number;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
}

export interface EntityTombstoneView {
    id: string;
    projectId: string | null;
    type: string | null;
    name: string;
    deletedAt: string;
}

export interface EntityListQuery {
    readonly limit: number;
    readonly cursor?: string | undefined;
    readonly type?: readonly string[] | undefined;
    readonly parentId?: string | undefined;
    readonly q?: string | undefined;
    readonly updatedSince?: Date | undefined;
    readonly include?: readonly string[] | undefined;
    readonly sort?: string | undefined;
}

export interface CreateEntityInput {
    readonly type: string;
    readonly name: string;
    readonly parentId?: string | null | undefined;
    readonly description?: string | null | undefined;
    readonly data?: Record<string, unknown> | undefined;
}

export interface UpdateEntityInput {
    readonly name?: string | undefined;
    readonly parentId?: string | null | undefined;
    readonly description?: string | null | undefined;
    readonly data?: Record<string, unknown> | undefined;
}

export interface CreateEntityTaskInput {
    readonly taskType: ShotType;
    readonly title?: string | undefined;
    readonly key?: string | undefined;
    readonly difficulty?: DifficultyTier | undefined;
    readonly description?: string | null | undefined;
    readonly departmentId?: string | null | undefined;
    readonly sceneNumber?: number | null | undefined;
}

const isoMicros = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const emptyCounts = emptyTaskCounts;
const totalOf = totalTaskCounts;
const entitySortFields = ["name", "updatedAt"] as const;

function timestampText(column: SQL | typeof entities.updatedAt | typeof entityTombstones.deletedAt): SQL<string> {
    return sql<string>`to_char(${column} AT TIME ZONE 'UTC', ${sql.raw(`'${isoMicros}'`)})`;
}

export class EntitiesService {
    public constructor(
        private readonly database: Database,
        private readonly presenter: ExternalPresenter,
        private readonly cursors: CursorCodec,
        private readonly webhooks: WebhooksService,
        private readonly eventTap?: ExternalEventTap
    ) {}

    public async listTypes(): Promise<{ id: string; name: string; allowedParents: string[] }[]> {
        const rows = await this.database.select().from(entityTypes).orderBy(entityTypes.id);
        return rows.map((row) => ({ id: row.id, name: row.name, allowedParents: [...row.allowedParents] }));
    }

    public async list(
        principal: ExternalPrincipal,
        projectId: string,
        query: EntityListQuery
    ): Promise<Paged<EntityView | EntityTombstoneView>> {
        assertProjectVisible(principal, projectId);
        const [proj] = await this.database.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
        if (proj === undefined) {
            throw new NotFoundError("Project");
        }

        const includeDeleted = query.include?.includes("deleted") ?? false;
        const sort = query.sort ?? (includeDeleted ? "updatedAt" : "name");
        const field = sort.startsWith("-") ? sort.slice(1) : sort;
        if (!(entitySortFields as readonly string[]).includes(field)) {
            throw new BadRequestError("Unsupported sort.", ErrorCode.BadRequest, [{ path: "query.sort", message: "unsupported sort" }]);
        }
        if (includeDeleted && field !== "updatedAt") {
            throw new BadRequestError(
                "include=deleted can only be combined with sort=updatedAt or sort=-updatedAt.",
                ErrorCode.BadRequest,
                [{ path: "query.sort", message: "must be updatedAt or -updatedAt with include=deleted" }]
            );
        }
        const descending = sort.startsWith("-");
        const bind = JSON.stringify([
            principal.principalKey,
            projectId,
            sort,
            includeDeleted,
            query.type ?? null,
            query.parentId ?? null,
            query.q ?? null,
            query.updatedSince?.toISOString() ?? null
        ]);
        const after = query.cursor === undefined ? null : this.cursors.decode<string[]>(query.cursor, bind);

        const conditions: (SQL | undefined)[] = [
            eq(entities.projectId, projectId),
            query.type === undefined || query.type.length === 0 ? undefined : inArray(entities.entityTypeId, [...query.type]),
            query.parentId === undefined
                ? undefined
                : query.parentId === "root"
                  ? isNull(entities.parentId)
                  : eq(entities.parentId, query.parentId),
            query.q === undefined
                ? undefined
                : or(ilike(entities.name, `%${escapeLike(query.q)}%`), ilike(entities.description, `%${escapeLike(query.q)}%`)),
            query.updatedSince === undefined ? undefined : gte(entities.updatedAt, query.updatedSince),
            after === null
                ? undefined
                : field === "updatedAt"
                  ? sql`(${timestampText(entities.updatedAt)}, ${entities.id}) ${descending ? sql`<` : sql`>`} (${after[0]}, ${after[1]}::uuid)`
                  : sql`(${entities.name}, ${entities.id}) ${descending ? sql`<` : sql`>`} (${after[0]}, ${after[1]}::uuid)`
        ];

        const orderByExpr =
            field === "updatedAt"
                ? [
                      descending ? sql`${entities.updatedAt} desc` : sql`${entities.updatedAt} asc`,
                      descending ? sql`${entities.id} desc` : sql`${entities.id} asc`
                  ]
                : [
                      descending ? sql`${entities.name} desc` : sql`${entities.name} asc`,
                      descending ? sql`${entities.id} desc` : sql`${entities.id} asc`
                  ];

        const live = await this.database
            .select({ entity: entities, tUpdated: timestampText(entities.updatedAt) })
            .from(entities)
            .where(and(...conditions))
            .orderBy(...orderByExpr)
            .limit(query.limit + 1);

        const cursorOf = (row: { entity: EntityRecord; tUpdated: string }): string =>
            this.cursors.encode(field === "updatedAt" ? [row.tUpdated, row.entity.id] : [row.entity.name, row.entity.id], bind);

        if (!includeDeleted) {
            const countsMap = await this.taskCountsByEntity(
                principal,
                live.slice(0, query.limit).map((r) => r.entity.id)
            );
            const hasMore = live.length > query.limit;
            const sliced = live.slice(0, query.limit);
            const data = sliced.map((r) => toEntityView(r.entity, countsMap.get(r.entity.id) ?? emptyCounts()));
            const last = sliced.at(-1);
            return { data, page: { limit: query.limit, hasMore, nextCursor: hasMore && last !== undefined ? cursorOf(last) : null } };
        }

        const countsMap = await this.taskCountsByEntity(
            principal,
            live.map((r) => r.entity.id)
        );
        const liveItems: (EntityView | EntityTombstoneView)[] = live.map((r) =>
            toEntityView(r.entity, countsMap.get(r.entity.id) ?? emptyCounts())
        );
        if (live.length > query.limit) {
            return {
                data: liveItems.slice(0, query.limit),
                page: { limit: query.limit, hasMore: true, nextCursor: cursorOf(live[query.limit - 1]!) }
            };
        }

        const deletedExcluded = query.parentId !== undefined || query.q !== undefined;
        const remaining = query.limit - live.length + 1;
        const tombstoneRows = deletedExcluded
            ? []
            : await this.database
                  .select({ row: entityTombstones, tDeleted: timestampText(entityTombstones.deletedAt) })
                  .from(entityTombstones)
                  .where(
                      and(
                          eq(entityTombstones.projectId, projectId),
                          query.type === undefined || query.type.length === 0
                              ? undefined
                              : inArray(entityTombstones.entityTypeId, [...query.type]),
                          query.updatedSince === undefined ? undefined : gte(entityTombstones.deletedAt, query.updatedSince),
                          after === null
                              ? undefined
                              : sql`(${entityTombstones.deletedAt}, ${entityTombstones.entityId}) ${descending ? sql`<` : sql`>`} (${after[0]}::timestamptz, ${after[1]}::uuid)`
                      )
                  )
                  .orderBy(
                      descending ? sql`${entityTombstones.deletedAt} desc` : sql`${entityTombstones.deletedAt} asc`,
                      descending ? sql`${entityTombstones.entityId} desc` : sql`${entityTombstones.entityId} asc`
                  )
                  .limit(remaining);

        const tombItems: EntityTombstoneView[] = tombstoneRows.map(({ row }) => ({
            id: row.entityId,
            projectId: row.projectId,
            type: row.entityTypeId,
            name: row.name,
            deletedAt: row.deletedAt.toISOString()
        }));
        const combined = [...liveItems, ...tombItems];
        const hasMore = combined.length > query.limit;
        const pageData = combined.slice(0, query.limit);
        const lastIdx = pageData.length - 1;
        let nextCursor: string | null = null;
        if (hasMore && lastIdx >= 0) {
            if (lastIdx < live.length) {
                nextCursor = cursorOf(live[lastIdx]!);
            } else {
                const tomb = tombstoneRows[lastIdx - live.length]!;
                nextCursor = this.cursors.encode([tomb.tDeleted, tomb.row.entityId], bind);
            }
        }
        return { data: pageData, page: { limit: query.limit, hasMore, nextCursor } };
    }

    public async get(principal: ExternalPrincipal, entityId: string): Promise<EntityView> {
        const entity = await this.requireEntity(principal, entityId);
        let parent: EntityParentSummary | null = null;
        if (entity.parentId !== null) {
            const [parentRow] = await this.database
                .select({ id: entities.id, type: entities.entityTypeId, name: entities.name })
                .from(entities)
                .where(eq(entities.id, entity.parentId))
                .limit(1);
            if (parentRow !== undefined) {
                parent = parentRow;
            }
        }
        const countsMap = await this.taskCountsByEntity(principal, [entity.id]);
        return toEntityView(entity, countsMap.get(entity.id) ?? emptyCounts(), parent);
    }

    public async listTasks(
        principal: ExternalPrincipal,
        entityId: string,
        query: { readonly limit: number; readonly cursor?: string | undefined; readonly includeDescendants?: boolean | undefined }
    ): Promise<Paged<TaskView>> {
        await this.requireEntity(principal, entityId);
        const entityIds = query.includeDescendants === true ? await this.collectSubtreeIds(entityId) : [entityId];
        const bind = JSON.stringify([principal.principalKey, entityId, query.includeDescendants ?? false]);
        const after = query.cursor === undefined ? null : this.cursors.decode<[string, string]>(query.cursor, bind);

        const rows = await this.database
            .select()
            .from(shots)
            .where(
                and(
                    inArray(shots.entityId, entityIds),
                    visibleShotsFilter(principal),
                    after === null ? undefined : sql`(${shots.shotCode}, ${shots.id}) > (${after[0]}, ${after[1]}::uuid)`
                )
            )
            .orderBy(shots.shotCode, shots.id)
            .limit(query.limit + 1);
        const views = await this.presenter.tasks(principal, rows.slice(0, query.limit));
        const hasMore = rows.length > query.limit;
        const last = views.at(-1);
        return {
            data: views,
            page: {
                limit: query.limit,
                hasMore,
                nextCursor: hasMore && last !== undefined ? this.cursors.encode([last.key, last.id], bind) : null
            }
        };
    }

    public async create(principal: ExternalPrincipal, projectId: string, input: CreateEntityInput): Promise<EntityView> {
        this.assertCanWriteEntities(principal);
        assertProjectVisible(principal, projectId);
        const [proj] = await this.database.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
        if (proj === undefined) {
            throw new NotFoundError("Project");
        }

        const entityType = await this.requireEntityType(input.type);
        const parentId = input.parentId ?? null;
        await this.validateParent(projectId, entityType, parentId);

        let legacySceneId: string | null = null;
        const data = input.data ?? {};
        if (entityType.id === "sequence" && typeof data.number === "number" && Number.isInteger(data.number) && data.number > 0) {
            const sortOrder = typeof data.sortOrder === "number" && Number.isInteger(data.sortOrder) ? data.sortOrder : data.number;
            await this.database
                .insert(scenes)
                .values({
                    projectId,
                    number: data.number,
                    title: input.name,
                    description: input.description ?? null,
                    sortOrder
                })
                .onConflictDoNothing({ target: [scenes.projectId, scenes.number] });
            const [sceneRow] = await this.database
                .select({ id: scenes.id })
                .from(scenes)
                .where(and(eq(scenes.projectId, projectId), eq(scenes.number, data.number)))
                .limit(1);
            if (sceneRow !== undefined) {
                const [synced] = await this.database.select().from(entities).where(eq(entities.legacySceneId, sceneRow.id)).limit(1);
                if (synced !== undefined) {
                    const view = toEntityView(synced, emptyCounts());
                    await this.webhooks.emit("entity.updated", { projectId, departmentId: null }, { action: "created", entity: view });
                    return view;
                }
                legacySceneId = sceneRow.id;
            }
        }

        let created: EntityRecord;
        try {
            const [row] = await this.database
                .insert(entities)
                .values({
                    projectId,
                    entityTypeId: entityType.id,
                    parentId,
                    name: input.name.trim(),
                    description: input.description ?? null,
                    data,
                    legacySceneId
                })
                .returning();
            if (row === undefined) {
                throw new Error("Entity insert returned no row.");
            }
            created = row;
        } catch (error: unknown) {
            if (isUniqueViolation(error)) {
                throw new ConflictError("An entity with that type and name already exists here.");
            }
            throw error;
        }

        const view = toEntityView(created, emptyCounts());
        await this.webhooks.emit("entity.updated", { projectId, departmentId: null }, { action: "created", entity: view });
        return view;
    }

    public async update(
        principal: ExternalPrincipal,
        entityId: string,
        input: UpdateEntityInput,
        assertIfMatch: (version: number) => void
    ): Promise<EntityView> {
        this.assertCanWriteEntities(principal);
        const existing = await this.requireEntity(principal, entityId);
        assertIfMatch(existing.version);

        if (input.parentId !== undefined) {
            const entityType = await this.requireEntityType(existing.entityTypeId);
            await this.validateParent(existing.projectId, entityType, input.parentId, existing.id);
        }

        let updated: EntityRecord;
        try {
            const [row] = await this.database
                .update(entities)
                .set({
                    ...(input.name === undefined ? {} : { name: input.name.trim() }),
                    ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
                    ...(input.description === undefined ? {} : { description: input.description }),
                    ...(input.data === undefined ? {} : { data: input.data })
                })
                .where(eq(entities.id, entityId))
                .returning();
            if (row === undefined) {
                throw new NotFoundError("Entity");
            }
            updated = row;
        } catch (error: unknown) {
            if (isUniqueViolation(error)) {
                throw new ConflictError("An entity with that type and name already exists here.");
            }
            throw error;
        }

        const countsMap = await this.taskCountsByEntity(principal, [updated.id]);
        const view = toEntityView(updated, countsMap.get(updated.id) ?? emptyCounts());
        await this.webhooks.emit(
            "entity.updated",
            { projectId: updated.projectId, departmentId: null },
            { action: "updated", entity: view }
        );
        return view;
    }

    public async delete(principal: ExternalPrincipal, entityId: string, assertIfMatch: (version: number) => void): Promise<void> {
        this.assertCanWriteEntities(principal);
        const existing = await this.requireEntity(principal, entityId);
        assertIfMatch(existing.version);
        const deleted = await this.database.transaction(async (transaction) => {
            const [locked] = await transaction.select().from(entities).where(eq(entities.id, entityId)).limit(1).for("update");
            if (locked === undefined) {
                throw new NotFoundError("Entity");
            }
            const [child] = await transaction.select({ id: entities.id }).from(entities).where(eq(entities.parentId, entityId)).limit(1);
            if (child !== undefined) {
                throw new ConflictError("Remove or reparent child entities before deleting this entity.");
            }
            const [task] = await transaction.select({ id: shots.id }).from(shots).where(eq(shots.entityId, entityId)).limit(1);
            if (task !== undefined) {
                throw new ConflictError("Delete or reassign this entity's tasks before deleting this entity.");
            }
            const [removed] = await transaction.delete(entities).where(eq(entities.id, entityId)).returning();
            if (removed === undefined) {
                throw new NotFoundError("Entity");
            }
            return removed;
        });
        await this.webhooks.emit(
            "entity.updated",
            { projectId: deleted.projectId, departmentId: null },
            {
                action: "deleted",
                entity: {
                    id: deleted.id,
                    projectId: deleted.projectId,
                    type: deleted.entityTypeId,
                    name: deleted.name,
                    deletedAt: new Date().toISOString()
                }
            }
        );
    }

    public async createTask(principal: ExternalPrincipal, entityId: string, input: CreateEntityTaskInput): Promise<TaskView> {
        this.assertCanWriteEntities(principal);
        const entity = await this.requireEntity(principal, entityId);
        const deptSlug = shotTypeToDepartment[input.taskType];
        const [deptRow] =
            input.departmentId !== undefined && input.departmentId !== null
                ? await this.database.select().from(departments).where(eq(departments.id, input.departmentId)).limit(1)
                : await this.database.select().from(departments).where(eq(departments.slug, deptSlug)).limit(1);

        if (deptRow === undefined) {
            throw new UnprocessableError("Department for taskType was not found.", ErrorCode.ValidationFailed);
        }
        if (principal.client.departmentIds.length > 0 && !principal.client.departmentIds.includes(deptRow.id)) {
            throw new NotFoundError("Entity");
        }

        let sceneId: string | null = null;
        let sceneNumber: number | null = input.sceneNumber ?? null;
        if (sceneNumber === null) {
            const sceneMeta = await this.resolveAncestorScene(entity);
            if (sceneMeta !== null) {
                sceneId = sceneMeta.sceneId;
                sceneNumber = sceneMeta.sceneNumber;
            }
        }

        const rawKey = input.key?.trim();
        const rawTitle = input.title?.trim();
        const shotCode = rawKey !== undefined && rawKey.length > 0 ? rawKey : this.generateTaskCode(entity.name, input.taskType);
        const title = rawTitle !== undefined && rawTitle.length > 0 ? rawTitle : `${entity.name} - ${input.taskType.replace(/_/gu, " ")}`;

        let inserted: typeof shots.$inferSelect;
        try {
            const [row] = await this.database
                .insert(shots)
                .values({
                    projectId: entity.projectId,
                    entityId: entity.id,
                    sceneId,
                    sceneNumber,
                    shotCode,
                    title,
                    description: input.description ?? null,
                    difficultyTier: input.difficulty ?? DifficultyTier.Medium,
                    shotType: input.taskType,
                    departmentId: deptRow.id,
                    createdBy: principal.user?.id ?? null
                })
                .returning();
            if (row === undefined) {
                throw new Error("Task insert returned no row.");
            }
            inserted = row;
        } catch (error: unknown) {
            if (isUniqueViolation(error)) {
                throw new ConflictError("A task with this key already exists.");
            }
            throw error;
        }

        this.eventTap?.notify({ type: NotificationType.ShotCreated, shot: shotReferenceOf(inserted) });
        const [view] = await this.presenter.tasks(principal, [inserted]);
        if (view === undefined) {
            throw new NotFoundError("Task");
        }
        return view;
    }

    public assertCanWriteEntities(principal: ExternalPrincipal): void {
        if (principal.client.isSandbox) {
            throw new ForbiddenError("Sandbox clients cannot mutate production entities.");
        }
        if (principal.user !== null && !hasAtLeast(principal.user.role, Role.Admin)) {
            throw new ForbiddenError("Admin role or trusted integration credential required to write entities.");
        }
    }

    private async requireEntity(principal: ExternalPrincipal, entityId: string): Promise<EntityRecord> {
        const [entity] = await this.database.select().from(entities).where(eq(entities.id, entityId)).limit(1);
        if (entity === undefined) {
            throw new NotFoundError("Entity");
        }
        assertProjectVisible(principal, entity.projectId, "Entity");
        return entity;
    }

    private async requireEntityType(typeId: string): Promise<EntityTypeRecord> {
        const [row] = await this.database.select().from(entityTypes).where(eq(entityTypes.id, typeId)).limit(1);
        if (row === undefined) {
            throw new UnprocessableError(`Unknown entity type "${typeId}".`, ErrorCode.ValidationFailed, [
                { path: "body.type", message: "unknown entity type" }
            ]);
        }
        return row;
    }

    private async validateParent(projectId: string, entityType: EntityTypeRecord, parentId: string | null, selfId?: string): Promise<void> {
        if (parentId === null) {
            return;
        }
        if (selfId !== undefined && parentId === selfId) {
            throw new UnprocessableError("An entity cannot be its own parent.", ErrorCode.ValidationFailed, [
                { path: "body.parentId", message: "self-parenting not allowed" }
            ]);
        }
        if (entityType.allowedParents.length === 0) {
            throw new UnprocessableError(`${entityType.name} entities cannot have a parent.`, ErrorCode.ValidationFailed, [
                { path: "body.parentId", message: "parentId must be null for this entity type" }
            ]);
        }
        const [parent] = await this.database.select().from(entities).where(eq(entities.id, parentId)).limit(1);
        if (parent === undefined || parent.projectId !== projectId) {
            throw new UnprocessableError("Parent entity was not found in this project.", ErrorCode.ValidationFailed, [
                { path: "body.parentId", message: "parent entity missing" }
            ]);
        }
        if (!entityType.allowedParents.includes(parent.entityTypeId)) {
            throw new UnprocessableError(
                `${entityType.name} parent must be one of: ${entityType.allowedParents.join(", ")}.`,
                ErrorCode.ValidationFailed,
                [{ path: "body.parentId", message: "invalid parent entity type" }]
            );
        }
        if (selfId !== undefined) {
            let cursor: EntityRecord | undefined = parent;
            for (let depth = 0; depth < 10 && cursor !== undefined && cursor.parentId !== null; depth += 1) {
                if (cursor.parentId === selfId) {
                    throw new UnprocessableError("Parent assignment creates a cycle.", ErrorCode.ValidationFailed, [
                        { path: "body.parentId", message: "hierarchy cycle" }
                    ]);
                }
                const [nextRow] = await this.database.select().from(entities).where(eq(entities.id, cursor.parentId)).limit(1);
                cursor = nextRow;
            }
        }
    }

    private async resolveAncestorScene(entity: EntityRecord): Promise<{ sceneId: string; sceneNumber: number } | null> {
        const sceneEntityId = entity.legacySceneId ?? entity.parentId;
        if (sceneEntityId === null) {
            return null;
        }
        const [scene] = await this.database
            .select({ id: scenes.id, number: scenes.number })
            .from(scenes)
            .where(eq(scenes.id, sceneEntityId))
            .limit(1);
        if (scene !== undefined) {
            return { sceneId: scene.id, sceneNumber: scene.number };
        }
        if (entity.parentId !== null) {
            const [parentEntity] = await this.database
                .select({ legacySceneId: entities.legacySceneId })
                .from(entities)
                .where(eq(entities.id, entity.parentId))
                .limit(1);
            if (parentEntity?.legacySceneId !== null && parentEntity?.legacySceneId !== undefined) {
                const [parentScene] = await this.database
                    .select({ id: scenes.id, number: scenes.number })
                    .from(scenes)
                    .where(eq(scenes.id, parentEntity.legacySceneId))
                    .limit(1);
                if (parentScene !== undefined) {
                    return { sceneId: parentScene.id, sceneNumber: parentScene.number };
                }
            }
        }
        return null;
    }

    private async collectSubtreeIds(rootId: string): Promise<string[]> {
        const visited = new Set<string>([rootId]);
        let frontier = [rootId];
        for (let depth = 0; depth < 6 && frontier.length > 0; depth += 1) {
            const children = await this.database.select({ id: entities.id }).from(entities).where(inArray(entities.parentId, frontier));
            frontier = [];
            for (const child of children) {
                if (!visited.has(child.id)) {
                    visited.add(child.id);
                    frontier.push(child.id);
                }
            }
        }
        return [...visited];
    }

    private taskCountsByEntity(principal: ExternalPrincipal, ids: readonly string[]): Promise<Map<string, TaskCounts>> {
        return countsByShotColumn(this.database, shots.entityId, ids, visibleShotsFilter(principal));
    }

    private generateTaskCode(entityName: string, shotType: ShotType): string {
        const prefix = entityName
            .toUpperCase()
            .replace(/[^A-Z0-9]+/gu, "-")
            .replace(/^-+|-+$/gu, "")
            .slice(0, 18);
        const tag = shotType
            .toUpperCase()
            .replace(/[^A-Z0-9]+/gu, "")
            .slice(0, 8);
        const suffix = randomBytes(2).toString("hex").toUpperCase();
        return `${prefix || "TASK"}-${tag}-${suffix}`.slice(0, 50);
    }
}

export function toEntityView(row: EntityRecord, taskCounts: TaskCounts, parent?: EntityParentSummary | null): EntityView {
    return {
        id: row.id,
        projectId: row.projectId,
        type: row.entityTypeId,
        name: row.name,
        parentId: row.parentId,
        ...(parent === undefined ? {} : { parent }),
        description: row.description,
        data: row.data,
        taskCount: totalOf(taskCounts),
        taskCounts,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        deletedAt: null
    };
}
