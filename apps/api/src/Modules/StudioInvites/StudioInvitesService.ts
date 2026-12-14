import {
    ScreenplayRole,
    StudioInviteStatus,
    type AcceptStudioInviteDto,
    type RemoveStudioInviteDto,
    type SaveStudioInviteDto,
    type StudioInviteDto,
    type StudioInviteImportResultDto
} from "@platform/contracts";
import { and, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { BadRequestError, NotFoundError } from "../../Common/Errors/ApplicationError.js";
import { toIso } from "../../Common/Http/Schemas.js";
import { isForeignKeyViolation, type Database, type DatabaseExecutor } from "../../Infrastructure/Database/Database.js";
import { screenplays, studioInvites, users, type StudioInviteRecord } from "../../Infrastructure/Database/Schema.js";

export interface StudioInviteInput {
    readonly targetId: string;
    readonly discordId: string;
    readonly username: string;
    readonly avatarUrl: string | null;
    readonly invitedBy: string;
    readonly invitedAt?: string | undefined;
    readonly role: ScreenplayRole;
    readonly status: StudioInviteStatus;
    readonly acceptedAt: string | null;
    readonly scriptId: string | null;
    readonly scriptTitle: string | null;
}

export interface StudioInviteRecipient {
    readonly userId: string | null;
    readonly discordId: string | null;
}

export interface StudioInviteImportItem extends StudioInviteInput {
    readonly id: string;
}

const writeLockKey = "studio-invites";

function toStudioInviteDto(record: StudioInviteRecord): StudioInviteDto {
    return {
        id: record.id,
        targetId: record.target,
        discordId: record.discordId,
        username: record.username,
        avatarUrl: record.avatarUrl,
        invitedBy: record.invitedBy,
        invitedAt: toIso(record.invitedAt),
        role: record.role,
        status: record.status,
        acceptedAt: toIso(record.acceptedAt),
        scriptId: record.screenplayId,
        scriptTitle: record.scriptTitle
    };
}

function recipientCondition(recipient: StudioInviteRecipient): SQL | undefined {
    const conditions: SQL[] = [];
    if (recipient.userId !== null) {
        conditions.push(eq(studioInvites.target, recipient.userId), eq(studioInvites.id, recipient.userId));
    }
    if (recipient.discordId !== null) {
        conditions.push(eq(studioInvites.discordId, recipient.discordId), eq(studioInvites.target, recipient.discordId));
    }
    return conditions.length === 0 ? undefined : or(...conditions);
}

function scriptScope(scriptId: string | null): SQL {
    return scriptId === null ? isNull(studioInvites.screenplayId) : eq(studioInvites.screenplayId, scriptId);
}

function registeredUserId(candidate: string | null): SQL {
    return sql`(select ${users.id} from ${users} where ${users.id}::text = ${candidate})`;
}

async function lockWrites(executor: DatabaseExecutor): Promise<void> {
    await executor.execute(sql`select pg_advisory_xact_lock(hashtext(${writeLockKey}))`);
}

interface StudioInviteColumns {
    readonly screenplayId: string | null;
    readonly target: string;
    readonly targetUserId: SQL;
    readonly discordId: string;
    readonly username: string;
    readonly avatarUrl: string | null;
    readonly invitedBy: string;
    readonly role: ScreenplayRole;
    readonly status: StudioInviteStatus;
    readonly scriptTitle: string | null;
    readonly invitedAt: Date;
    readonly acceptedAt: Date | null;
}

function changesOf(input: StudioInviteInput): StudioInviteColumns {
    return {
        screenplayId: input.scriptId,
        target: input.targetId,
        targetUserId: registeredUserId(input.targetId),
        discordId: input.discordId,
        username: input.username,
        avatarUrl: input.avatarUrl,
        invitedBy: input.invitedBy,
        role: input.role,
        status: input.status,
        scriptTitle: input.scriptTitle,
        invitedAt: input.invitedAt === undefined ? new Date() : new Date(input.invitedAt),
        acceptedAt: input.acceptedAt === null ? null : new Date(input.acceptedAt)
    };
}

function acceptanceOf(recipient: StudioInviteRecipient): PgUpdateSetSource<typeof studioInvites> {
    const changes: PgUpdateSetSource<typeof studioInvites> = { status: StudioInviteStatus.Accepted, acceptedAt: new Date() };
    if (recipient.userId !== null) {
        changes.target = recipient.userId;
        changes.targetUserId = registeredUserId(recipient.userId);
    }
    return changes;
}

export function generateStudioInviteId(): string {
    return `inv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function toStudioInviteInput(dto: SaveStudioInviteDto): StudioInviteInput {
    return {
        targetId: dto.targetId,
        discordId: dto.discordId,
        username: dto.username,
        avatarUrl: dto.avatarUrl ?? null,
        invitedBy: dto.invitedBy,
        invitedAt: dto.invitedAt,
        role: dto.role ?? ScreenplayRole.Editor,
        status: dto.status ?? StudioInviteStatus.Pending,
        acceptedAt: dto.acceptedAt ?? null,
        scriptId: dto.scriptId ?? null,
        scriptTitle: dto.scriptTitle ?? null
    };
}

export function toStudioInviteRecipient(
    dto: AcceptStudioInviteDto | { userId?: string | null; discordId?: string | null }
): StudioInviteRecipient {
    return { userId: dto.userId ?? null, discordId: dto.discordId ?? null };
}

function removalMatch(dto: RemoveStudioInviteDto): SQL | undefined {
    if (dto.recipient === undefined) {
        return or(eq(studioInvites.id, dto.target), eq(studioInvites.target, dto.target), eq(studioInvites.discordId, dto.target));
    }
    const condition = recipientCondition(toStudioInviteRecipient(dto.recipient));
    if (condition === undefined) {
        throw new BadRequestError("A user id or Discord id is required.");
    }
    // recipient-scoped declines must match the exact invite id, never target/discord wildcards
    return and(eq(studioInvites.id, dto.target), condition);
}

export class StudioInvitesService {
    public constructor(private readonly database: Database) {}

    public async list(scriptId: string | null): Promise<StudioInviteDto[]> {
        const rows = await this.database
            .select()
            .from(studioInvites)
            .where(scriptId === null ? undefined : or(isNull(studioInvites.screenplayId), eq(studioInvites.screenplayId, scriptId)))
            .orderBy(desc(studioInvites.invitedAt), desc(studioInvites.id));
        return rows.map(toStudioInviteDto);
    }

    public async listForRecipient(recipient: StudioInviteRecipient): Promise<StudioInviteDto[]> {
        const condition = recipientCondition(recipient);
        if (condition === undefined) {
            throw new BadRequestError("A user id or Discord id is required.");
        }
        const rows = await this.database
            .select()
            .from(studioInvites)
            .where(condition)
            .orderBy(desc(studioInvites.invitedAt), desc(studioInvites.id));
        return rows.map(toStudioInviteDto);
    }

    public async save(id: string, input: StudioInviteInput): Promise<StudioInviteDto> {
        try {
            return await this.database.transaction(async (transaction) => {
                await lockWrites(transaction);
                await transaction
                    .delete(studioInvites)
                    .where(
                        and(
                            or(eq(studioInvites.target, input.targetId), eq(studioInvites.discordId, input.discordId)),
                            scriptScope(input.scriptId)
                        )
                    );
                const [record] = await transaction
                    .insert(studioInvites)
                    .values({ ...changesOf(input), id })
                    .onConflictDoUpdate({ target: studioInvites.id, set: changesOf(input) })
                    .returning();
                if (record === undefined) {
                    throw new NotFoundError("Studio invite");
                }
                return toStudioInviteDto(record);
            });
        } catch (error: unknown) {
            if (isForeignKeyViolation(error)) {
                throw new NotFoundError("Screenplay");
            }
            throw error;
        }
    }

    public async accept(id: string, recipient: StudioInviteRecipient): Promise<StudioInviteDto> {
        const condition = recipientCondition(recipient);
        if (condition === undefined) {
            throw new BadRequestError("A user id or Discord id is required.");
        }
        const [record] = await this.database
            .update(studioInvites)
            .set(acceptanceOf(recipient))
            .where(and(eq(studioInvites.id, id), condition))
            .returning();
        if (record === undefined) {
            throw new NotFoundError("Studio invite");
        }
        return toStudioInviteDto(record);
    }

    public async remove(dto: RemoveStudioInviteDto): Promise<boolean> {
        const scriptId = dto.scriptId ?? null;
        const match = removalMatch(dto);
        const removed = await this.database
            .delete(studioInvites)
            .where(scriptId === null ? match : and(match, eq(studioInvites.screenplayId, scriptId)))
            .returning({ id: studioInvites.id });
        return removed.length > 0;
    }

    public async import(items: readonly StudioInviteImportItem[]): Promise<StudioInviteImportResultDto> {
        const scriptIds = [...new Set(items.map((item) => item.scriptId).filter((scriptId): scriptId is string => scriptId !== null))];
        const existing =
            scriptIds.length === 0
                ? new Set<string>()
                : new Set(
                      (await this.database.select({ id: screenplays.id }).from(screenplays).where(inArray(screenplays.id, scriptIds))).map(
                          (row) => row.id
                      )
                  );
        const accepted = items.filter((item) => item.scriptId === null || existing.has(item.scriptId));
        const skipped = items
            .filter((item) => item.scriptId !== null && !existing.has(item.scriptId))
            .map((item) => ({ id: item.id, reason: "screenplay not found" }));
        await this.database.transaction(async (transaction) => {
            await lockWrites(transaction);
            for (const item of accepted) {
                await transaction
                    .insert(studioInvites)
                    .values({ ...changesOf(item), id: item.id })
                    .onConflictDoUpdate({ target: studioInvites.id, set: changesOf(item) });
            }
        });
        return { imported: accepted.length, skipped };
    }
}
