import { isGrabBoxShotType } from "@platform/contracts";
import { and, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { NotFoundError } from "../../Common/Errors/ApplicationError.js";
import { DifficultyTier, ShotType, TaskStatus } from "../../Domain/Enums.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import { departments, projects, scenes, shots, type ProjectRecord, type SceneRecord } from "../../Infrastructure/Database/Schema.js";
import { seniorPriorityTiers, tierDaysOf } from "../Shots/DeliverablePolicy.js";
import type { CursorCodec } from "./Cursor.js";
import { assertProjectVisible, visibleShotsFilter } from "./ExternalGuards.js";
import { escapeLike, pageOf, type Paged } from "./ExternalHttp.js";
import { countsByShotColumn, emptyTaskCounts, type TaskCounts } from "./ExternalTaskStatus.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";

export type { TaskCounts };

const taskTypeNames: Readonly<Record<ShotType, string>> = {
    [ShotType.Modelling3d]: "3D Modelling",
    [ShotType.Rigging]: "Rigging",
    [ShotType.Animation]: "Animation",
    [ShotType.Vfx]: "VFX",
    [ShotType.SurfaceTextureArt]: "Surface and Texture Art",
    [ShotType.Lighting]: "Lighting",
    [ShotType.ConceptArt]: "Concept Art",
    [ShotType.VideoEditing]: "Video Editing",
    [ShotType.SoundDesign]: "Sound Design",
    [ShotType.VoiceActing]: "Voice Acting"
};

const taskTypeEntity: Readonly<Record<ShotType, "shot" | "asset" | "sequence">> = {
    [ShotType.Modelling3d]: "asset",
    [ShotType.Rigging]: "asset",
    [ShotType.SurfaceTextureArt]: "asset",
    [ShotType.ConceptArt]: "asset",
    [ShotType.Animation]: "shot",
    [ShotType.Vfx]: "shot",
    [ShotType.Lighting]: "shot",
    [ShotType.VideoEditing]: "sequence",
    [ShotType.SoundDesign]: "sequence",
    [ShotType.VoiceActing]: "sequence"
};

function normalizeForEntityFilter(value: string): "shot" | "asset" | "sequence" | null {
    if (value === "character" || value === "prop" || value === "environment" || value === "asset") {
        return "asset";
    }
    if (value === "sequence") {
        return "sequence";
    }
    if (value === "shot") {
        return "shot";
    }
    return null;
}

const difficultyNames: Readonly<Record<DifficultyTier, string>> = {
    [DifficultyTier.Easy]: "Easy",
    [DifficultyTier.Medium]: "Medium",
    [DifficultyTier.Hard]: "Hard",
    [DifficultyTier.Complex]: "Complex"
};

const emptyCounts = emptyTaskCounts;

export interface ProjectListQuery {
    readonly limit: number;
    readonly cursor?: string | undefined;
    readonly q?: string | undefined;
}

export interface SceneListQuery {
    readonly limit: number;
    readonly cursor?: string | undefined;
    readonly projectId?: readonly string[] | undefined;
    readonly departmentId?: string | undefined;
    readonly q?: string | undefined;
    readonly updatedSince?: Date | undefined;
}

export class CatalogService {
    public constructor(
        private readonly database: Database,
        private readonly cursors: CursorCodec
    ) {}

    public async listProjects(principal: ExternalPrincipal, query: ProjectListQuery): Promise<Paged<ProjectView>> {
        const bind = `projects|${principal.principalKey}|${query.q ?? ""}`;
        const after = query.cursor === undefined ? null : this.cursors.decode<[string, string]>(query.cursor, bind);
        const conditions: (SQL | undefined)[] = [
            principal.client.projectIds.length === 0 ? undefined : inArray(projects.id, [...principal.client.projectIds]),
            query.q === undefined
                ? undefined
                : or(ilike(projects.name, `%${escapeLike(query.q)}%`), ilike(projects.slug, `%${escapeLike(query.q)}%`)),
            after === null ? undefined : sql`(${projects.name}, ${projects.id}) > (${after[0]}, ${after[1]}::uuid)`
        ];
        const rows = await this.database
            .select()
            .from(projects)
            .where(and(...conditions))
            .orderBy(projects.name, projects.id)
            .limit(query.limit + 1);
        const visible = rows.slice(0, query.limit);
        const counts = await this.countsBy(
            principal,
            shots.projectId,
            visible.map((row) => row.id)
        );
        const views = rows.map((row) => projectView(row, counts.get(row.id) ?? emptyCounts()));
        return pageOf(views, query.limit, (view) => this.cursors.encode([view.name, view.id], bind));
    }

    public async getProject(principal: ExternalPrincipal, id: string): Promise<ProjectView> {
        assertProjectVisible(principal, id);
        const [row] = await this.database.select().from(projects).where(eq(projects.id, id)).limit(1);
        if (row === undefined) {
            throw new NotFoundError("Project");
        }
        const counts = await this.countsBy(principal, shots.projectId, [row.id]);
        return projectView(row, counts.get(row.id) ?? emptyCounts());
    }

    public async listScenes(principal: ExternalPrincipal, query: SceneListQuery): Promise<Paged<SceneView>> {
        const bind = `scenes|${principal.principalKey}|${JSON.stringify([query.projectId ?? [], query.departmentId ?? "", query.q ?? "", query.updatedSince?.toISOString() ?? ""])}`;
        const after = query.cursor === undefined ? null : this.cursors.decode<[string, number, number]>(query.cursor, bind);
        const conditions: (SQL | undefined)[] = [
            principal.client.projectIds.length === 0 ? undefined : inArray(scenes.projectId, [...principal.client.projectIds]),
            query.projectId === undefined || query.projectId.length === 0 ? undefined : inArray(scenes.projectId, [...query.projectId]),
            query.departmentId === undefined
                ? undefined
                : sql`exists (select 1 from ${shots} where ${shots.sceneId} = ${scenes.id} and ${shots.departmentId} = ${query.departmentId}::uuid)`,
            query.q === undefined ? undefined : ilike(scenes.title, `%${escapeLike(query.q)}%`),
            query.updatedSince === undefined ? undefined : sql`${scenes.updatedAt} >= ${query.updatedSince.toISOString()}::timestamptz`,
            after === null
                ? undefined
                : sql`(${scenes.projectId}, ${scenes.sortOrder}, ${scenes.number}) > (${after[0]}::uuid, ${after[1]}::int, ${after[2]}::int)`
        ];
        const rows = await this.database
            .select()
            .from(scenes)
            .where(and(...conditions))
            .orderBy(scenes.projectId, scenes.sortOrder, scenes.number)
            .limit(query.limit + 1);
        const counts = await this.countsBy(
            principal,
            shots.sceneId,
            rows.slice(0, query.limit).map((row) => row.id)
        );
        const views = rows.map((row) => sceneView(row, counts.get(row.id) ?? emptyCounts()));
        const byId = new Map(rows.map((row) => [row.id, row]));
        return pageOf(views, query.limit, (view) => {
            const row = byId.get(view.id);
            return this.cursors.encode([view.projectId, row?.sortOrder ?? 0, view.number], bind);
        });
    }

    public async getScene(principal: ExternalPrincipal, id: string): Promise<SceneView> {
        const [row] = await this.database.select().from(scenes).where(eq(scenes.id, id)).limit(1);
        if (row === undefined) {
            throw new NotFoundError("Scene");
        }
        assertProjectVisible(principal, row.projectId, "Scene");
        const counts = await this.countsBy(principal, shots.sceneId, [row.id]);
        return sceneView(row, counts.get(row.id) ?? emptyCounts());
    }

    public async taskTypes(
        departmentId: string | undefined,
        forEntity?: string
    ): Promise<
        { id: ShotType; name: string; departmentId: string | null; forEntity: "shot" | "asset" | "sequence"; grabBoxEnabled: boolean }[]
    > {
        const rows = await this.database.select({ id: departments.id, shotTypes: departments.shotTypes }).from(departments);
        const departmentOf = new Map<ShotType, string>();
        for (const row of rows) {
            for (const shotType of row.shotTypes) {
                departmentOf.set(shotType, row.id);
            }
        }
        const normalizedEntity = forEntity === undefined ? null : normalizeForEntityFilter(forEntity);
        return Object.values(ShotType)
            .map((id) => ({
                id,
                name: taskTypeNames[id],
                departmentId: departmentOf.get(id) ?? null,
                forEntity: taskTypeEntity[id],
                grabBoxEnabled: isGrabBoxShotType(id)
            }))
            .filter(
                (entry) =>
                    (departmentId === undefined || entry.departmentId === departmentId) &&
                    (normalizedEntity === null || entry.forEntity === normalizedEntity)
            );
    }

    public async departments(principal: ExternalPrincipal): Promise<{ id: string; slug: string; name: string; taskTypes: ShotType[] }[]> {
        const rows = await this.database.select().from(departments).orderBy(departments.name);
        const allowed = principal.client.departmentIds;
        return rows
            .filter((row) => allowed.length === 0 || allowed.includes(row.id))
            .map((row) => ({ id: row.id, slug: row.slug, name: row.name, taskTypes: [...row.shotTypes] }));
    }

    public difficulties(): { id: DifficultyTier; name: string; deadlineDays: number; seniorPriority: boolean }[] {
        return Object.values(DifficultyTier).map((id) => ({
            id,
            name: difficultyNames[id],
            deadlineDays: tierDaysOf(id),
            seniorPriority: seniorPriorityTiers.has(id)
        }));
    }

    public statuses(): {
        id: TaskStatus;
        name: string;
        description: string;
        terminal: boolean;
        transitions: { to: TaskStatus; requiredScopes: string[]; noteRequired: boolean }[];
    }[] {
        return [
            {
                id: TaskStatus.Available,
                name: "Available",
                description: "In the pool, waiting for a contributor to claim it.",
                terminal: false,
                transitions: [{ to: TaskStatus.Claimed, requiredScopes: ["tasks:write"], noteRequired: false }]
            },
            {
                id: TaskStatus.Claimed,
                name: "Claimed",
                description: "A contributor holds the task and is actively working on it.",
                terminal: false,
                transitions: [
                    { to: TaskStatus.Available, requiredScopes: ["tasks:write"], noteRequired: false },
                    { to: TaskStatus.Submitted, requiredScopes: ["tasks:write"], noteRequired: false }
                ]
            },
            {
                id: TaskStatus.Retake,
                name: "Retake",
                description: "Sent back for revision while still held by the contributor.",
                terminal: false,
                transitions: [
                    { to: TaskStatus.Available, requiredScopes: ["tasks:write"], noteRequired: false },
                    { to: TaskStatus.Submitted, requiredScopes: ["tasks:write"], noteRequired: false }
                ]
            },
            {
                id: TaskStatus.Submitted,
                name: "Submitted",
                description: "Handed in and waiting for review.",
                terminal: false,
                transitions: [
                    { to: TaskStatus.Approved, requiredScopes: ["tasks:write", "tasks:review"], noteRequired: false },
                    { to: TaskStatus.Retake, requiredScopes: ["tasks:write", "tasks:review"], noteRequired: true }
                ]
            },
            { id: TaskStatus.Approved, name: "Approved", description: "Accepted by a supervisor.", terminal: true, transitions: [] }
        ];
    }

    private countsBy(
        principal: ExternalPrincipal,
        column: typeof shots.projectId | typeof shots.sceneId,
        ids: readonly string[]
    ): Promise<Map<string, TaskCounts>> {
        return countsByShotColumn(this.database, column, ids, visibleShotsFilter(principal));
    }
}

export interface ProjectView {
    id: string;
    slug: string;
    name: string;
    description: string | null;
    taskCounts: TaskCounts;
    createdAt: string;
    updatedAt: string;
}

export interface SceneView {
    id: string;
    projectId: string;
    number: number;
    title: string | null;
    description: string | null;
    sortOrder: number;
    taskCounts: TaskCounts;
    createdAt: string;
    updatedAt: string;
}

function projectView(row: ProjectRecord, taskCounts: TaskCounts): ProjectView {
    return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        taskCounts,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString()
    };
}

function sceneView(row: SceneRecord, taskCounts: TaskCounts): SceneView {
    return {
        id: row.id,
        projectId: row.projectId,
        number: row.number,
        title: row.title,
        description: row.description,
        sortOrder: row.sortOrder,
        taskCounts,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString()
    };
}
