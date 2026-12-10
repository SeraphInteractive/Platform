import { and, inArray, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { ShotStatus, SubmissionStatus, TaskStatus } from "../../Domain/Enums.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import { shots, type ShotRecord, type SubmissionRecord } from "../../Infrastructure/Database/Schema.js";

export interface TaskCounts {
    available: number;
    claimed: number;
    retake: number;
    submitted: number;
    approved: number;
}

export function emptyTaskCounts(): TaskCounts {
    return { available: 0, claimed: 0, retake: 0, submitted: 0, approved: 0 };
}

export function totalTaskCounts(counts: TaskCounts): number {
    return counts.available + counts.claimed + counts.retake + counts.submitted + counts.approved;
}

export type LatestSubmissionForStatus = Pick<SubmissionRecord, "status" | "contributorId" | "createdAt">;

/** Resolves the public task status, deriving 'retake' while a revision request is open for the current claim. */
export function effectiveTaskStatusOf(
    shot: Pick<ShotRecord, "status" | "claimedBy" | "claimedAt">,
    latestSubmission: LatestSubmissionForStatus | null | undefined
): TaskStatus {
    if (
        shot.status === ShotStatus.Claimed &&
        latestSubmission !== null &&
        latestSubmission !== undefined &&
        latestSubmission.status === SubmissionStatus.RevisionRequested &&
        latestSubmission.contributorId === shot.claimedBy &&
        (shot.claimedAt === null || latestSubmission.createdAt.getTime() >= shot.claimedAt.getTime())
    ) {
        return TaskStatus.Retake;
    }
    return shot.status as unknown as TaskStatus;
}

/** Matches derived task status in SQL, scoped strictly to the active claim so abandoned revisions reset on re-claim. */
export function effectiveTaskStatusSql(): SQL<TaskStatus> {
    // qualify "shots" explicitly so drizzle never strips table names inside correlated subqueries
    return sql<TaskStatus>`(case
        when ${sql.raw(`"shots"."status" = '${ShotStatus.Claimed}'`)} and exists (
            select 1
            from "submissions" as "latest_sub"
            where "latest_sub"."shot_id" = "shots"."id"
              and ${sql.raw(`"latest_sub"."status" = '${SubmissionStatus.RevisionRequested}'`)}
              and "latest_sub"."contributor_id" = "shots"."claimed_by"
              and ("shots"."claimed_at" is null or "latest_sub"."created_at" >= "shots"."claimed_at")
              and not exists (
                  select 1
                  from "submissions" as "newer_sub"
                  where "newer_sub"."shot_id" = "shots"."id"
                    and "newer_sub"."version" > "latest_sub"."version"
              )
        ) then ${sql.raw(`'${TaskStatus.Retake}'`)}
        else "shots"."status"::text
    end)`;
}

/** Aggregates task counts grouped by project, scene, or entity id using the derived external status buckets. */
export async function countsByShotColumn(
    database: Database,
    column: PgColumn,
    ids: readonly string[],
    visibilityFilter: SQL | undefined
): Promise<Map<string, TaskCounts>> {
    const result = new Map<string, TaskCounts>();
    if (ids.length === 0) {
        return result;
    }
    const classified = database
        .select({
            id: sql<string | null>`${column}`.as("group_id"),
            status: effectiveTaskStatusSql().as("effective_status")
        })
        .from(shots)
        .where(and(inArray(column, [...ids]), visibilityFilter))
        .as("classified");
    const rows = await database
        .select({
            id: classified.id,
            status: classified.status,
            total: sql<number>`count(*)::int`
        })
        .from(classified)
        .groupBy(classified.id, classified.status);
    for (const row of rows) {
        if (row.id === null) {
            continue;
        }
        const counts = result.get(row.id) ?? emptyTaskCounts();
        counts[row.status] = row.total;
        result.set(row.id, counts);
    }
    return result;
}
