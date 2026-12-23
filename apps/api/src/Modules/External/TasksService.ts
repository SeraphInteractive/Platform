import { shotTypeRequiredSpecialties } from "@platform/contracts";
import { and, desc, eq, gte, ilike, inArray, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import {
    BadRequestError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    UnauthorizedError,
    UnprocessableError
} from "../../Common/Errors/ApplicationError.js";
import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import { actorOfUser } from "../../Common/Security/Principal.js";
import { ReviewDecision, ShotStatus, SubmissionStatus, TaskStatus, type DifficultyTier, type ShotType } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import type { KeyValueStore } from "../../Infrastructure/Cache/KeyValueStore.js";
import { isUniqueViolation, type Database } from "../../Infrastructure/Database/Database.js";
import {
    departments,
    shotTombstones,
    shots,
    submissions,
    taskPreviews,
    users,
    type ShotRecord
} from "../../Infrastructure/Database/Schema.js";
import { NotificationType, shotReferenceOf } from "../../Infrastructure/Notifications/Notification.js";
import { tierDaysOf } from "../Shots/DeliverablePolicy.js";
import type { ReviewsService } from "../Shots/ReviewsService.js";
import { deliverableOwnerCacheKey, deliverableOwnerTtlSeconds, type ShotsService } from "../Shots/ShotsService.js";
import type { CursorCodec } from "./Cursor.js";
import type { ExternalEventTap } from "./ExternalEventTap.js";
import { assertScopes, assertShotVisible, requireUserCredential, visibleShotsFilter } from "./ExternalGuards.js";
import { checkIfMatch, escapeLike, uuidPattern, type Paged } from "./ExternalHttp.js";
import type { ExternalPresenter, TaskView } from "./ExternalPresenter.js";
import { effectiveTaskStatusOf, effectiveTaskStatusSql } from "./ExternalTaskStatus.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";
import type { WebhooksService } from "./WebhooksService.js";

export interface TaskTombstone {
    readonly id: string;
    readonly key: string;
    readonly projectId: string | null;
    readonly departmentId: string | null;
    readonly deletedAt: string;
}

export interface TaskListQuery {
    readonly limit: number;
    readonly cursor?: string | undefined;
    readonly projectId?: readonly string[] | undefined;
    readonly departmentId?: readonly string[] | undefined;
    readonly entityId?: readonly string[] | undefined;
    readonly taskType?: readonly ShotType[] | undefined;
    readonly status?: readonly TaskStatus[] | undefined;
    readonly difficulty?: readonly DifficultyTier[] | undefined;
    readonly sceneId?: readonly string[] | undefined;
    readonly scene?: readonly number[] | undefined;
    readonly assignee?: string | undefined;
    readonly key?: string | undefined;
    readonly q?: string | undefined;
    readonly updatedSince?: Date | undefined;
    readonly include?: readonly string[] | undefined;
    readonly sort?: string | undefined;
}

export interface SetStatusInput {
    readonly status: TaskStatus;
    readonly assigneeId?: string | undefined;
    readonly note?: string | undefined;
}

export interface AssignTaskInput {
    readonly assigneeId: string | null;
    readonly note?: string | null | undefined;
}

interface KeyColumn {
    readonly expr: SQL;
    readonly cast: "int" | "text" | "timestamptz" | "uuid";
}

interface SortPlan {
    readonly columns: readonly KeyColumn[];
    readonly valueOf: (row: ListRow, index: number) => string | number;
    readonly descending: boolean;
}

interface ListRow {
    readonly shot: ShotRecord;
    readonly tUpdated: string;
    readonly tCreated: string;
    readonly tDeadline: string;
}

const farFuture = "9999-12-31T23:59:59.999999Z";
const isoMicros = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const sortFields = ["scene", "key", "updatedAt", "deadlineAt", "createdAt"] as const;
type SortField = (typeof sortFields)[number];

function timestampText(column: SQL | AnyColumn): SQL<string> {
    return sql<string>`to_char(${column} AT TIME ZONE 'UTC', ${sql.raw(`'${isoMicros}'`)})`;
}

function sortPlanOf(sort: string): SortPlan {
    const descending = sort.startsWith("-");
    const field = (descending ? sort.slice(1) : sort) as SortField;
    const idColumn: KeyColumn = { expr: sql`${shots.id}`, cast: "uuid" };
    switch (field) {
        case "scene":
            return {
                descending,
                columns: [
                    { expr: sql`coalesce(${shots.sceneNumber}, 0)`, cast: "int" },
                    { expr: sql`${shots.shotCode}`, cast: "text" },
                    idColumn
                ],
                valueOf: (row, index) => [row.shot.sceneNumber ?? 0, row.shot.shotCode, row.shot.id][index] ?? ""
            };
        case "key":
            return {
                descending,
                columns: [{ expr: sql`${shots.shotCode}`, cast: "text" }, idColumn],
                valueOf: (row, index) => [row.shot.shotCode, row.shot.id][index] ?? ""
            };
        case "deadlineAt":
            return {
                descending,
                columns: [{ expr: sql`coalesce(${shots.deadlineAt}, ${farFuture}::timestamptz)`, cast: "timestamptz" }, idColumn],
                valueOf: (row, index) => [row.tDeadline, row.shot.id][index] ?? ""
            };
        case "createdAt":
            return {
                descending,
                columns: [{ expr: sql`${shots.createdAt}`, cast: "timestamptz" }, idColumn],
                valueOf: (row, index) => [row.tCreated, row.shot.id][index] ?? ""
            };
        default:
            return {
                descending,
                columns: [{ expr: sql`${shots.updatedAt}`, cast: "timestamptz" }, idColumn],
                valueOf: (row, index) => [row.tUpdated, row.shot.id][index] ?? ""
            };
    }
}

function validSort(sort: string): boolean {
    const field = sort.startsWith("-") ? sort.slice(1) : sort;
    return (sortFields as readonly string[]).includes(field);
}

export function toAuthenticatedUser(row: typeof users.$inferSelect): AuthenticatedUser {
    if (row.deletedAt !== null || row.discordId === null || row.deletionRequestedAt !== null) {
        throw new UnauthorizedError("This account is no longer active.");
    }
    return {
        id: row.id,
        discordId: row.discordId,
        discordUsername: row.discordUsername,
        role: row.role,
        specialties: row.specialties,
        isBlacklisted: row.isBlacklisted,
        isPendingDeletion: false,
        termsVersion: row.termsVersion,
        isVerified: row.emailVerifiedAt !== null
    };
}

export class TasksService {
    public constructor(
        private readonly database: Database,
        private readonly keyValueStore: KeyValueStore,
        private readonly shotsService: ShotsService,
        private readonly reviewsService: ReviewsService,
        private readonly presenter: ExternalPresenter,
        private readonly cursors: CursorCodec,
        private readonly eventTap: ExternalEventTap | undefined,
        private readonly webhooks?: WebhooksService
    ) {}

    public async list(principal: ExternalPrincipal, query: TaskListQuery): Promise<Paged<TaskView | TaskTombstone>> {
        const includeDeleted = query.include?.includes("deleted") ?? false;
        const sort = query.sort ?? (includeDeleted ? "updatedAt" : "scene");
        if (!validSort(sort)) {
            throw new BadRequestError("Unsupported sort.", ErrorCode.BadRequest, [{ path: "query.sort", message: "unsupported sort" }]);
        }
        if (includeDeleted && sort.replace(/^-/u, "") !== "updatedAt") {
            throw new BadRequestError(
                "include=deleted can only be combined with sort=updatedAt or sort=-updatedAt.",
                ErrorCode.BadRequest,
                [{ path: "query.sort", message: "must be updatedAt or -updatedAt with include=deleted" }]
            );
        }
        if (query.assignee === "me" && principal.user === null) {
            throw new BadRequestError("assignee=me needs a user-delegated credential.", ErrorCode.BadRequest, [
                { path: "query.assignee", message: "requires a user-delegated credential" }
            ]);
        }
        const plan = sortPlanOf(sort);
        const bind = JSON.stringify([
            principal.principalKey,
            sort,
            includeDeleted,
            query.projectId ?? null,
            query.departmentId ?? null,
            query.entityId ?? null,
            query.taskType ?? null,
            query.status ?? null,
            query.difficulty ?? null,
            query.sceneId ?? null,
            query.scene ?? null,
            query.assignee ?? null,
            query.key ?? null,
            query.q ?? null,
            query.updatedSince?.toISOString() ?? null
        ]);
        const after = query.cursor === undefined ? null : this.cursors.decode<(string | number)[]>(query.cursor, bind);
        if (after !== null && after.length !== plan.columns.length) {
            throw new BadRequestError("The cursor is invalid or has expired.", ErrorCode.BadRequest, [
                { path: "query.cursor", message: "invalid or expired cursor" }
            ]);
        }
        const comparison = (columns: SQL[], casts: readonly string[]): SQL | undefined =>
            after === null
                ? undefined
                : sql`(${sql.join(columns, sql`, `)}) ${plan.descending ? sql`<` : sql`>`} (${sql.join(
                      after.map((value, index) => sql`${value}::${sql.raw(casts[index] ?? "text")}`),
                      sql`, `
                  )})`;

        const conditions: (SQL | undefined)[] = [
            visibleShotsFilter(principal),
            query.projectId === undefined ? undefined : inArray(shots.projectId, [...query.projectId]),
            query.departmentId === undefined ? undefined : inArray(shots.departmentId, [...query.departmentId]),
            query.entityId === undefined ? undefined : inArray(shots.entityId, [...query.entityId]),
            query.taskType === undefined ? undefined : inArray(shots.shotType, [...query.taskType]),
            query.status === undefined ? undefined : inArray(effectiveTaskStatusSql(), [...query.status]),
            query.difficulty === undefined ? undefined : inArray(shots.difficultyTier, [...query.difficulty]),
            query.sceneId === undefined ? undefined : inArray(shots.sceneId, [...query.sceneId]),
            query.scene === undefined ? undefined : inArray(shots.sceneNumber, [...query.scene]),
            query.key === undefined ? undefined : eq(shots.shotCode, query.key),
            query.q === undefined
                ? undefined
                : or(ilike(shots.shotCode, `%${escapeLike(query.q)}%`), ilike(shots.title, `%${escapeLike(query.q)}%`)),
            query.updatedSince === undefined ? undefined : gte(shots.updatedAt, query.updatedSince),
            query.assignee === undefined
                ? undefined
                : query.assignee === "unassigned"
                  ? isNull(shots.claimedBy)
                  : eq(shots.claimedBy, query.assignee === "me" ? (principal.user?.id ?? "") : query.assignee),
            comparison(
                plan.columns.map((column) => column.expr),
                plan.columns.map((column) => column.cast)
            )
        ];
        const live = await this.database
            .select({
                shot: shots,
                tUpdated: timestampText(shots.updatedAt),
                tCreated: timestampText(shots.createdAt),
                tDeadline: sql<string>`coalesce(${timestampText(shots.deadlineAt)}, ${farFuture}::text)`
            })
            .from(shots)
            .where(and(...conditions))
            .orderBy(...plan.columns.map((column) => (plan.descending ? sql`${column.expr} desc` : sql`${column.expr} asc`)))
            .limit(query.limit + 1);

        const cursorOfLive = (row: ListRow): string =>
            this.cursors.encode(
                plan.columns.map((_column, index) => plan.valueOf(row, index)),
                bind
            );

        if (!includeDeleted) {
            const hasMore = live.length > query.limit;
            const pageRows = live.slice(0, query.limit);
            const views = await this.presenter.tasks(
                principal,
                pageRows.map((row) => row.shot)
            );
            const last = pageRows.at(-1);
            return {
                data: views,
                page: { limit: query.limit, hasMore, nextCursor: hasMore && last !== undefined ? cursorOfLive(last) : null }
            };
        }

        const tombstones = await this.tombstones(principal, query, after, plan.descending);
        interface Entry {
            readonly at: string;
            readonly id: string;
            readonly live: ListRow | null;
            readonly tombstone: (typeof tombstones)[number] | null;
        }
        const entries: Entry[] = [
            ...live.map((row) => ({ at: row.tUpdated, id: row.shot.id, live: row, tombstone: null })),
            ...tombstones.map((row) => ({ at: row.tDeleted, id: row.tombstone.shotId, live: null, tombstone: row }))
        ];
        entries.sort((left, right) => {
            const order = left.at === right.at ? (left.id < right.id ? -1 : left.id > right.id ? 1 : 0) : left.at < right.at ? -1 : 1;
            return plan.descending ? -order : order;
        });
        const hasMore = entries.length > query.limit;
        const pageEntries = entries.slice(0, query.limit);
        const views = await this.presenter.tasks(
            principal,
            pageEntries.flatMap((entry) => (entry.live === null ? [] : [entry.live.shot]))
        );
        const viewById = new Map(views.map((view) => [view.id, view]));
        const data = pageEntries.flatMap((entry): (TaskView | TaskTombstone)[] => {
            if (entry.live !== null) {
                const view = viewById.get(entry.live.shot.id);
                return view === undefined ? [] : [view];
            }
            const tomb = entry.tombstone?.tombstone;
            return tomb === undefined
                ? []
                : [
                      {
                          id: tomb.shotId,
                          key: tomb.shotCode,
                          projectId: tomb.projectId,
                          departmentId: tomb.departmentId,
                          deletedAt: tomb.deletedAt.toISOString()
                      }
                  ];
        });
        const last = pageEntries.at(-1);
        return {
            data,
            page: {
                limit: query.limit,
                hasMore,
                nextCursor: hasMore && last !== undefined ? this.cursors.encode([last.at, last.id], bind) : null
            }
        };
    }

    public async get(principal: ExternalPrincipal, reference: string): Promise<TaskView> {
        const shot = await this.requireShot(principal, reference);
        const [view] = await this.presenter.tasks(principal, [shot]);
        if (view === undefined) {
            throw new NotFoundError("Task");
        }
        return view;
    }

    /** Resolves a task by UUID or shot code. Out-of-scope tasks look exactly like missing ones. */
    public async requireShot(principal: ExternalPrincipal, reference: string): Promise<ShotRecord> {
        const [shot] = await this.database
            .select()
            .from(shots)
            .where(uuidPattern.test(reference) ? eq(shots.id, reference) : eq(shots.shotCode, reference))
            .limit(1);
        if (shot === undefined) {
            throw new NotFoundError("Task");
        }
        assertShotVisible(principal, shot);
        return shot;
    }

    public async setStatus(
        principal: ExternalPrincipal,
        reference: string,
        input: SetStatusInput,
        request: FastifyRequest
    ): Promise<TaskView> {
        const shot = await this.requireShot(principal, reference);
        const [latest] = await this.database
            .select({
                status: submissions.status,
                contributorId: submissions.contributorId,
                createdAt: submissions.createdAt
            })
            .from(submissions)
            .where(eq(submissions.shotId, shot.id))
            .orderBy(desc(submissions.version))
            .limit(1);
        const currentStatus = effectiveTaskStatusOf(shot, latest ?? null);
        const target = input.status;
        const sameAssignee =
            target !== TaskStatus.Claimed ||
            (input.assigneeId === undefined
                ? principal.user === null || principal.user.id === shot.claimedBy
                : input.assigneeId === shot.claimedBy);
        if (currentStatus === target && sameAssignee) {
            return this.get(principal, shot.id);
        }
        const transition = `${currentStatus}->${target}`;
        const allowed = [
            "available->claimed",
            "claimed->available",
            "claimed->submitted",
            "retake->available",
            "retake->submitted",
            "submitted->approved",
            "submitted->retake",
            "submitted->claimed"
        ];
        if (!allowed.includes(transition)) {
            throw new ConflictError(`A task cannot move from ${currentStatus} to ${target}.`, ErrorCode.InvalidStatusTransition);
        }
        checkIfMatch(request, principal.client.requireIfMatch, shot.version);

        switch (transition) {
            case "available->claimed":
                await this.claim(principal, shot, input);
                break;
            case "claimed->available":
            case "retake->available": {
                const actor = await this.actingUser(principal, shot);
                await this.shotsService.release(actor, shot.id, input.note ?? null);
                break;
            }
            case "claimed->submitted":
            case "retake->submitted":
                await this.submit(principal, shot, input);
                break;
            default:
                await this.review(principal, shot, target === TaskStatus.Approved, input);
        }
        await this.eventTap?.settle();
        return this.get(principal, shot.id);
    }

    public async claimAction(principal: ExternalPrincipal, reference: string, request: FastifyRequest): Promise<TaskView> {
        const user = requireUserCredential(principal);
        const shot = await this.requireShot(principal, reference);
        if (shot.status === ShotStatus.Claimed && shot.claimedBy === user.id) {
            return this.get(principal, shot.id);
        }
        if (shot.status !== ShotStatus.Available) {
            throw new ConflictError(`Shot ${shot.shotCode} is ${shot.status} and cannot be claimed.`, ErrorCode.ShotUnavailable);
        }
        checkIfMatch(request, principal.client.requireIfMatch, shot.version);
        await this.shotsService.claim(user, shot.id, { allowInternal: true });
        await this.eventTap?.settle();
        return this.get(principal, shot.id);
    }

    public async assignAction(
        principal: ExternalPrincipal,
        reference: string,
        input: AssignTaskInput,
        request: FastifyRequest
    ): Promise<TaskView> {
        const shot = await this.requireShot(principal, reference);
        if (shot.status !== ShotStatus.Available && shot.status !== ShotStatus.Claimed) {
            throw new ConflictError(`Tasks in status ${shot.status} cannot be assigned.`, ErrorCode.InvalidStatusTransition);
        }
        if (principal.user !== null) {
            await this.assertCanAssignUser(principal.user, shot);
        }
        checkIfMatch(request, principal.client.requireIfMatch, shot.version);

        if (input.assigneeId === null) {
            if (shot.status === ShotStatus.Claimed) {
                const actor = await this.actingUser(principal, shot);
                await this.shotsService.release(actor, shot.id, input.note ?? null);
                await this.eventTap?.settle();
            }
            return this.get(principal, shot.id);
        }

        if (shot.status === ShotStatus.Claimed && shot.claimedBy === input.assigneeId) {
            return this.get(principal, shot.id);
        }

        const target = await this.loadUser(input.assigneeId, "assigneeId");
        if (shot.status === ShotStatus.Available) {
            await this.shotsService.claim(target, shot.id, { allowInternal: true, bypassSeniorLock: true });
            await this.eventTap?.settle();
            return this.get(principal, shot.id);
        }

        await this.reassignClaimedShot(shot, target);
        await this.eventTap?.settle();
        const summary = await this.presenter.summary(shot.id);
        if (summary !== null) {
            await this.webhooks?.emit(
                "task.assigned",
                { projectId: shot.projectId, departmentId: shot.departmentId },
                { task: summary, previousAssigneeId: shot.claimedBy, assigneeId: target.id }
            );
        }
        return this.get(principal, shot.id);
    }

    public async releaseAction(
        principal: ExternalPrincipal,
        reference: string,
        note: string | null | undefined,
        request: FastifyRequest
    ): Promise<TaskView> {
        const shot = await this.requireShot(principal, reference);
        if (shot.status === ShotStatus.Available) {
            return this.get(principal, shot.id);
        }
        if (shot.status !== ShotStatus.Claimed) {
            throw new ConflictError(`Only claimed tasks can be released; this task is ${shot.status}.`, ErrorCode.InvalidStatusTransition);
        }
        checkIfMatch(request, principal.client.requireIfMatch, shot.version);
        const actor = await this.actingUser(principal, shot);
        await this.shotsService.release(actor, shot.id, note ?? null);
        await this.eventTap?.settle();
        return this.get(principal, shot.id);
    }

    public async submitAction(
        principal: ExternalPrincipal,
        reference: string,
        note: string | null | undefined,
        request: FastifyRequest
    ): Promise<TaskView> {
        const shot = await this.requireShot(principal, reference);
        if (shot.status !== ShotStatus.Claimed) {
            throw new ConflictError(`Only claimed tasks can be submitted; this task is ${shot.status}.`, ErrorCode.InvalidStatusTransition);
        }
        checkIfMatch(request, principal.client.requireIfMatch, shot.version);
        await this.submit(principal, shot, { status: TaskStatus.Submitted, note: note ?? undefined });
        await this.eventTap?.settle();
        return this.get(principal, shot.id);
    }

    public async approveAction(
        principal: ExternalPrincipal,
        reference: string,
        note: string | null | undefined,
        request: FastifyRequest
    ): Promise<TaskView> {
        assertScopes(principal, "tasks:review");
        requireUserCredential(principal);
        const shot = await this.requireShot(principal, reference);
        if (shot.status !== ShotStatus.Submitted) {
            throw new ConflictError(
                `Only submitted tasks can be approved; this task is ${shot.status}.`,
                ErrorCode.InvalidStatusTransition
            );
        }
        checkIfMatch(request, principal.client.requireIfMatch, shot.version);
        await this.review(principal, shot, true, { status: TaskStatus.Approved, note: note ?? undefined });
        await this.eventTap?.settle();
        return this.get(principal, shot.id);
    }

    public async requestRevisionAction(
        principal: ExternalPrincipal,
        reference: string,
        note: string,
        request: FastifyRequest
    ): Promise<TaskView> {
        assertScopes(principal, "tasks:review");
        requireUserCredential(principal);
        const shot = await this.requireShot(principal, reference);
        if (shot.status !== ShotStatus.Submitted) {
            throw new ConflictError(
                `Only submitted tasks can be sent back for revision; this task is ${shot.status}.`,
                ErrorCode.InvalidStatusTransition
            );
        }
        checkIfMatch(request, principal.client.requireIfMatch, shot.version);
        await this.review(principal, shot, false, { status: TaskStatus.Retake, note });
        await this.eventTap?.settle();
        return this.get(principal, shot.id);
    }

    private async assertCanAssignUser(actor: AuthenticatedUser, shot: ShotRecord): Promise<void> {
        if (hasAtLeast(actor.role, Role.Admin)) {
            return;
        }
        if (actor.role !== Role.Supervisor) {
            throw new ForbiddenError("Only department supervisors, admins, or integrations can assign tasks.");
        }
        if (shot.departmentId === null) {
            throw new ForbiddenError("Supervisors can only assign tasks belonging to their department.");
        }
        const [dept] = await this.database
            .select({ supervisorSpecialties: departments.supervisorSpecialties })
            .from(departments)
            .where(eq(departments.id, shot.departmentId))
            .limit(1);
        if (dept === undefined || !actor.specialties.some((s) => dept.supervisorSpecialties.includes(s))) {
            throw new ForbiddenError("You are not authorized to assign tasks in this department.", ErrorCode.UnauthorizedDepartment);
        }
    }

    private async reassignClaimedShot(shot: ShotRecord, target: AuthenticatedUser): Promise<ShotRecord> {
        if (target.isBlacklisted) {
            throw new ForbiddenError("Target user is blacklisted and cannot hold tasks.", ErrorCode.UserBlacklisted);
        }
        if (!hasAtLeast(target.role, Role.Admin)) {
            if (!hasAtLeast(target.role, Role.Contributor)) {
                throw new ForbiddenError("Target user needs contributor role or higher to hold tasks.", ErrorCode.InsufficientRole);
            }
            const requiredSpecialties = shotTypeRequiredSpecialties[shot.shotType] ?? [];
            const hasSpecialty = requiredSpecialties.length === 0 || requiredSpecialties.some((s) => target.specialties.includes(s));
            let isDeptSupervisor = false;
            if (!hasSpecialty && hasAtLeast(target.role, Role.Supervisor) && shot.departmentId !== null) {
                const [dept] = await this.database
                    .select({ supervisorSpecialties: departments.supervisorSpecialties })
                    .from(departments)
                    .where(eq(departments.id, shot.departmentId))
                    .limit(1);
                isDeptSupervisor = dept !== undefined && target.specialties.some((s) => dept.supervisorSpecialties.includes(s));
            }
            if (!hasSpecialty && !isDeptSupervisor) {
                throw new ForbiddenError("Target user lacks the required specialty for this task.", ErrorCode.SpecialtyRequired);
            }
        }

        const now = new Date();
        let reassigned: ShotRecord;
        try {
            reassigned = await this.database.transaction(async (transaction) => {
                const [active] = await transaction
                    .select({ shotCode: shots.shotCode })
                    .from(shots)
                    .where(and(eq(shots.claimedBy, target.id), inArray(shots.status, [ShotStatus.Claimed, ShotStatus.Submitted])))
                    .limit(1);
                if (active !== undefined) {
                    throw new ConflictError(`${target.discordUsername} already holds ${active.shotCode}.`, ErrorCode.ActiveClaimExists);
                }
                const [updated] = await transaction
                    .update(shots)
                    .set({
                        claimedBy: target.id,
                        claimedAt: now,
                        deadlineAt: new Date(now.getTime() + tierDaysOf(shot.difficultyTier) * 86_400_000)
                    })
                    .where(eq(shots.id, shot.id))
                    .returning();
                if (updated === undefined) {
                    throw new NotFoundError("Task");
                }
                return updated;
            });
        } catch (error: unknown) {
            if (isUniqueViolation(error, "shots_one_active_claim_per_user")) {
                throw new ConflictError("Target user already holds an active claim.", ErrorCode.ActiveClaimExists);
            }
            throw error;
        }
        this.eventTap?.notify({ type: NotificationType.ShotUpdated, shot: shotReferenceOf(reassigned) });
        return reassigned;
    }

    private async claim(principal: ExternalPrincipal, shot: ShotRecord, input: SetStatusInput): Promise<void> {
        let assignee: AuthenticatedUser;
        if (principal.user !== null) {
            if (input.assigneeId !== undefined && input.assigneeId !== principal.user.id) {
                throw new ForbiddenError("A user-delegated credential can only assign tasks to its own user.");
            }
            assignee = principal.user;
        } else {
            if (input.assigneeId === undefined) {
                throw new UnprocessableError("assigneeId is required for integration credentials.", ErrorCode.ValidationFailed, [
                    { path: "body.assigneeId", message: "required" }
                ]);
            }
            assignee = await this.loadUser(input.assigneeId, "assigneeId");
        }
        await this.shotsService.claim(assignee, shot.id, { allowInternal: true });
    }

    private async submit(principal: ExternalPrincipal, shot: ShotRecord, input: SetStatusInput): Promise<void> {
        const actor = await this.actingUser(principal, shot);
        const [preview] = await this.database
            .select()
            .from(taskPreviews)
            .where(and(eq(taskPreviews.shotId, shot.id), eq(taskPreviews.kind, "video")))
            .orderBy(desc(taskPreviews.createdAt), desc(taskPreviews.id))
            .limit(1);
        if (preview === undefined) {
            throw new UnprocessableError("Attach a ready video preview before submitting.", ErrorCode.PreviewRequired, [
                { path: "body.status", message: "no ready video preview on this task" }
            ]);
        }
        // the submit pipeline only accepts uploads its owner registered; previews were verified by the external upload flow
        await this.keyValueStore.set(
            deliverableOwnerCacheKey(preview.storageKey),
            JSON.stringify({ shotId: shot.id, userId: actor.id }),
            deliverableOwnerTtlSeconds
        );
        await this.shotsService.submit(actor, shot.id, { videoKey: preview.storageKey, blendKey: null, notes: input.note ?? null });
    }

    private async review(principal: ExternalPrincipal, shot: ShotRecord, approve: boolean, input: SetStatusInput): Promise<void> {
        assertScopes(principal, "tasks:review");
        const reviewer = requireUserCredential(principal);
        if (!approve && (input.note === undefined || input.note.trim().length === 0)) {
            throw new UnprocessableError("A note is required when requesting a revision.", ErrorCode.NoteRequired, [
                { path: "body.note", message: "required for revision requests" }
            ]);
        }
        const [submission] = await this.database
            .select({ id: submissions.id })
            .from(submissions)
            .where(and(eq(submissions.shotId, shot.id), eq(submissions.status, SubmissionStatus.PendingReview)))
            .orderBy(desc(submissions.version))
            .limit(1);
        if (submission === undefined) {
            throw new ConflictError("There is no submission waiting for review.", ErrorCode.InvalidStatusTransition);
        }
        await this.reviewsService.review(
            actorOfUser(reviewer),
            submission.id,
            approve ? ReviewDecision.Approved : ReviewDecision.RevisionRequested,
            input.note ?? null
        );
    }

    /** The user the platform rules are applied to: the delegating user, or the current holder for integrations. */
    private async actingUser(principal: ExternalPrincipal, shot: ShotRecord): Promise<AuthenticatedUser> {
        if (principal.user !== null) {
            return principal.user;
        }
        if (shot.claimedBy === null) {
            throw new ConflictError("The task has no assignee.", ErrorCode.ShotUnavailable);
        }
        return this.loadUser(shot.claimedBy, "assignee");
    }

    private async loadUser(id: string, field: string): Promise<AuthenticatedUser> {
        const [row] = await this.database.select().from(users).where(eq(users.id, id)).limit(1);
        if (row === undefined) {
            throw new UnprocessableError(`${field} does not match a user.`, ErrorCode.ValidationFailed, [
                { path: `body.${field}`, message: "unknown user" }
            ]);
        }
        return toAuthenticatedUser(row);
    }

    private async tombstones(
        principal: ExternalPrincipal,
        query: TaskListQuery,
        after: readonly (string | number)[] | null,
        descending: boolean
    ): Promise<{ tombstone: typeof shotTombstones.$inferSelect; tDeleted: string }[]> {
        const excluded =
            query.status !== undefined ||
            query.entityId !== undefined ||
            query.taskType !== undefined ||
            query.difficulty !== undefined ||
            query.sceneId !== undefined ||
            query.scene !== undefined ||
            query.assignee !== undefined ||
            query.q !== undefined;
        if (excluded) {
            return [];
        }
        const { projectIds, departmentIds } = principal.client;
        const conditions: (SQL | undefined)[] = [
            projectIds.length === 0 ? undefined : inArray(shotTombstones.projectId, [...projectIds]),
            departmentIds.length === 0
                ? undefined
                : or(isNull(shotTombstones.departmentId), inArray(shotTombstones.departmentId, [...departmentIds])),
            query.projectId === undefined ? undefined : inArray(shotTombstones.projectId, [...query.projectId]),
            query.departmentId === undefined ? undefined : inArray(shotTombstones.departmentId, [...query.departmentId]),
            query.key === undefined ? undefined : eq(shotTombstones.shotCode, query.key),
            query.updatedSince === undefined ? undefined : gte(shotTombstones.deletedAt, query.updatedSince),
            after === null
                ? undefined
                : sql`(${shotTombstones.deletedAt}, ${shotTombstones.shotId}) ${descending ? sql`<` : sql`>`} (${String(after[0])}::timestamptz, ${String(after[1])}::uuid)`
        ];
        const rows = await this.database
            .select({ tombstone: shotTombstones, tDeleted: timestampText(shotTombstones.deletedAt) })
            .from(shotTombstones)
            .where(and(...conditions))
            .orderBy(
                descending ? sql`${shotTombstones.deletedAt} desc` : sql`${shotTombstones.deletedAt} asc`,
                descending ? sql`${shotTombstones.shotId} desc` : sql`${shotTombstones.shotId} asc`
            )
            .limit(query.limit + 1);
        return rows;
    }
}
