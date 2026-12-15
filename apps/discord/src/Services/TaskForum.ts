import {
    isGrabBoxShotType,
    ShotStatus,
    shotTypeToDepartment,
    SubmissionStatus,
    TaskStatus,
    type ShotDto,
    type ShotReference,
    type ShotType
} from "@platform/contracts";
import { ChannelType, type Client, type ForumChannel, type ThreadChannel } from "discord.js";
import type { Logger } from "pino";
import type { PlatformApiClient } from "../Api/PlatformApiClient.js";
import { asEdit, type V2Message } from "../Discord/Ui.js";
import { ChannelPurpose, type SettingsStore } from "../State/SettingsStore.js";
import { threadStarter } from "../Views/TaskViews.js";
import { forumTagNames } from "./ServerProvisioner.js";

export interface SyncSummary {
    readonly created: number;
    readonly updated: number;
    readonly removed: number;
    readonly failed: number;
}

export function referenceOf(
    shot: Pick<ShotDto, "id" | "shotCode" | "title" | "sceneNumber" | "difficultyTier"> &
        Partial<Pick<ShotDto, "shotType" | "departmentId">>
): ShotReference {
    return {
        id: shot.id,
        code: shot.shotCode,
        title: shot.title,
        sceneNumber: shot.sceneNumber,
        difficulty: shot.difficultyTier,
        shotType: shot.shotType,
        departmentId: shot.departmentId ?? null
    };
}

export function forumStatusOf(shot: Pick<ShotDto, "status" | "isRetake" | "latestSubmission">): TaskStatus {
    if (shot.isRetake === true) {
        return TaskStatus.Retake;
    }
    if (
        shot.isRetake === undefined &&
        shot.status === ShotStatus.Claimed &&
        shot.latestSubmission?.status === SubmissionStatus.RevisionRequested
    ) {
        return TaskStatus.Retake;
    }
    return shot.status as unknown as TaskStatus;
}

export class TaskForum {
    private readonly threadsByShot = new Map<string, string>();
    private readonly shotsByThread = new Map<string, string>();
    private readonly pendingThreads = new Map<string, Promise<string | null>>();

    public constructor(
        private readonly client: Client,
        private readonly guildId: string,
        private readonly settings: SettingsStore,
        private readonly api: PlatformApiClient,
        private readonly logger: Logger,
        private readonly webAppUrl?: string
    ) {}

    public async load(): Promise<void> {
        try {
            const maps = await this.api.listThreadMaps();
            for (const map of maps) {
                this.remember(map.shotId, map.discordThreadId);
            }
        } catch (error: unknown) {
            this.logger.warn({ err: error }, "failed to load task thread bindings");
        }
    }

    public threadFor(shotId: string): string | undefined {
        return this.threadsByShot.get(shotId);
    }

    public shotFor(threadId: string): string | undefined {
        return this.shotsByThread.get(threadId);
    }

    public async resolveShotFor(threadId: string): Promise<string | undefined> {
        const cached = this.shotsByThread.get(threadId);
        if (cached !== undefined) {
            return cached;
        }
        // fall back to the persisted binding when the cache is cold
        const remote = await this.api.getThreadMapByThread(threadId);
        if (remote !== null) {
            this.remember(remote.shotId, remote.discordThreadId);
            return remote.shotId;
        }
        return undefined;
    }

    public async forum(): Promise<ForumChannel | null> {
        const id = this.settings.channel(ChannelPurpose.TaskForum);
        if (id === undefined) {
            return null;
        }
        const channel = await this.client.channels.fetch(id).catch(() => null);
        return channel !== null && channel.type === ChannelType.GuildForum && channel.guildId === this.guildId ? channel : null;
    }

    public async forumFor(shotType?: ShotType, departmentId?: string | null): Promise<ForumChannel | null> {
        try {
            const depts = await this.api.listDepartments();
            let dept = departmentId ? depts.find((d) => d.id === departmentId) : undefined;
            if (dept === undefined && shotType !== undefined) {
                const targetSlug = shotTypeToDepartment[shotType];
                dept = depts.find((d) => d.slug === targetSlug);
            }
            if (dept?.discordForumId) {
                const channel = await this.client.channels.fetch(dept.discordForumId).catch(() => null);
                if (channel !== null && channel.type === ChannelType.GuildForum && channel.guildId === this.guildId) {
                    return channel;
                }
            }
        } catch {
            // fallback to default task forum
        }
        return this.forum();
    }

    public ensureThread(shot: ShotReference, description: string | null, status: TaskStatus): Promise<string | null> {
        const inFlight = this.pendingThreads.get(shot.id);
        if (inFlight !== undefined) {
            return inFlight;
        }
        const creation = this.createThread(shot, description, status).finally(() => this.pendingThreads.delete(shot.id));
        this.pendingThreads.set(shot.id, creation);
        return creation;
    }

    public async ensureThreadFor(shotId: string): Promise<string | null> {
        const shot = await this.api.getShot(shotId);
        return this.ensureThread(referenceOf(shot), shot.description, forumStatusOf(shot));
    }

    private async createThread(shot: ShotReference, description: string | null, status: TaskStatus): Promise<string | null> {
        if (shot.sceneNumber === null || (shot.shotType !== undefined && !isGrabBoxShotType(shot.shotType))) {
            return null;
        }
        const existing = await this.thread(shot.id);
        if (existing !== null) {
            return existing.id;
        }
        const forum = await this.forumFor(shot.shotType, shot.departmentId);
        if (forum === null) {
            return null;
        }
        const forumTag = forum.availableTags.find((t) => t.name === forumTagNames[status]);
        const tag = forumTag?.id ?? this.settings.forumTag(status);
        const thread = await forum.threads.create({
            name: this.threadName(shot),
            message: threadStarter(shot, description, this.webAppUrl),
            appliedTags: tag === undefined ? [] : [tag],
            reason: `Task ${shot.code}`
        });
        this.remember(shot.id, thread.id);
        await this.api.bindThread(shot.id, thread.id);
        return thread.id;
    }

    public async rename(shot: ShotReference): Promise<void> {
        const thread = await this.thread(shot.id);
        if (thread !== null && thread.name !== this.threadName(shot)) {
            await thread.setName(this.threadName(shot));
        }
    }

    public async setStatus(shotId: string, status: TaskStatus): Promise<void> {
        const thread = await this.thread(shotId);
        if (thread === null) {
            return;
        }
        const parentForum = thread.parent?.type === ChannelType.GuildForum ? thread.parent : null;
        const forumTag = parentForum?.availableTags.find((t) => t.name === forumTagNames[status]);
        const tag = forumTag?.id ?? this.settings.forumTag(status);
        if (tag === undefined) {
            return;
        }
        if (thread.appliedTags.length !== 1 || thread.appliedTags[0] !== tag) {
            await thread.setAppliedTags([tag]);
        }
        if (status === TaskStatus.Approved) {
            await thread.setLocked(true, "Task approved");
        } else if (thread.locked === true) {
            await thread.setLocked(false, "Task reopened");
        }

        // toggle the claim button in-place without wiping the branded task card
        try {
            const [starter, shot] = await Promise.all([
                thread.fetchStarterMessage().catch(() => null),
                this.api.getShot(shotId).catch(() => null)
            ]);
            if (starter !== null && shot !== null) {
                const updatedStarter = threadStarter(referenceOf(shot), shot.description, this.webAppUrl, status === TaskStatus.Available);
                await starter.edit(asEdit(updatedStarter)).catch(() => undefined);
            }
        } catch {
            // ignore transient starter message edit failure
        }
    }

    public async post(shotId: string, content: V2Message): Promise<void> {
        const thread = await this.thread(shotId);
        if (thread === null) {
            return;
        }
        if (thread.archived === true) {
            await thread.setArchived(false);
        }
        await thread.send(content);
    }

    public async remove(target: string | ShotReference): Promise<void> {
        const shotId = typeof target === "string" ? target : target.id;
        const shotCode = typeof target === "string" ? undefined : target.code;
        let thread = await this.thread(shotId);

        // search forum if binding is missing from memory cache
        if (thread === null && shotCode !== undefined) {
            const forum = await this.forum();
            if (forum !== null) {
                const active = await forum.threads.fetchActive().catch(() => null);
                if (active !== null) {
                    for (const [, t] of active.threads) {
                        if (
                            t.parentId === forum.id &&
                            (t.name === shotCode || t.name.startsWith(`${shotCode} - `) || t.name.startsWith(`${shotCode}: `))
                        ) {
                            thread = t;
                            break;
                        }
                    }
                }
                if (thread === null) {
                    const archived = await forum.threads.fetchArchived({ limit: 100 }).catch(() => null);
                    if (archived !== null) {
                        for (const [, t] of archived.threads) {
                            if (
                                t.parentId === forum.id &&
                                (t.name === shotCode || t.name.startsWith(`${shotCode} - `) || t.name.startsWith(`${shotCode}: `))
                            ) {
                                thread = t;
                                break;
                            }
                        }
                    }
                }
            }
        }

        if (thread !== null) {
            try {
                await thread.delete("Task deleted");
            } catch (error: unknown) {
                this.logger.warn({ err: error, threadId: thread.id }, "failed to delete thread, falling back to lock and archive");
                // fallback to lock and archive when delete fails (e.g. missing permissions)
                await thread.setLocked(true, "Task deleted").catch(() => undefined);
                await thread.setArchived(true, "Task deleted").catch(() => undefined);
            }
        }

        const threadId = this.threadsByShot.get(shotId);
        this.threadsByShot.delete(shotId);
        if (threadId !== undefined) {
            this.shotsByThread.delete(threadId);
        }
        if (thread !== null) {
            this.shotsByThread.delete(thread.id);
        }
        await this.api.unbindThread(shotId).catch((error: unknown) => {
            this.logger.warn({ err: error, shotId }, "failed to unbind thread");
        });
    }

    public async sync(shots: readonly ShotDto[]): Promise<SyncSummary> {
        const defaultForum = await this.forum();
        const depts = await this.api.listDepartments().catch(() => []);
        const deptForumIds = new Set<string>();
        const forums: ForumChannel[] = [];
        if (defaultForum !== null) {
            forums.push(defaultForum);
            deptForumIds.add(defaultForum.id);
        }
        for (const dept of depts) {
            if (dept.discordForumId && !deptForumIds.has(dept.discordForumId)) {
                const ch = await this.client.channels.fetch(dept.discordForumId).catch(() => null);
                if (ch !== null && ch.type === ChannelType.GuildForum && ch.guildId === this.guildId) {
                    forums.push(ch);
                    deptForumIds.add(ch.id);
                }
            }
        }
        if (forums.length === 0) {
            throw new Error("No task forums are configured. Run /bot-setup first.");
        }
        let created = 0;
        let updated = 0;
        let failed = 0;
        const known = new Set<string>();
        for (const shot of shots) {
            try {
                const targetStatus = forumStatusOf(shot);
                const reference = referenceOf(shot);
                const existing = await this.thread(shot.id);
                if (existing === null) {
                    const threadId = await this.ensureThread(reference, shot.description, targetStatus);
                    if (threadId !== null) {
                        known.add(threadId);
                        created++;
                    }
                    continue;
                }
                known.add(existing.id);
                const parentForum = existing.parent?.type === ChannelType.GuildForum ? existing.parent : await this.forumFor(shot.shotType);
                const forumTag = parentForum?.availableTags.find((t) => t.name === forumTagNames[targetStatus]);
                const tag = forumTag?.id ?? this.settings.forumTag(targetStatus);
                const shouldBeLocked = targetStatus === TaskStatus.Approved;
                const stale =
                    existing.name !== this.threadName(reference) ||
                    (tag !== undefined && (existing.appliedTags.length !== 1 || existing.appliedTags[0] !== tag)) ||
                    existing.locked !== shouldBeLocked;
                if (stale) {
                    await this.rename(reference);
                    await this.setStatus(shot.id, targetStatus);
                    updated++;
                }
            } catch (error: unknown) {
                failed++;
                this.logger.warn({ err: error, shotId: shot.id }, "failed to sync task thread");
            }
        }

        let removed = 0;
        for (const forum of forums) {
            try {
                const active = await forum.threads.fetchActive();
                for (const [threadId, thread] of active.threads) {
                    if (thread.parentId === forum.id && !known.has(threadId) && thread.ownerId === this.client.user?.id) {
                        await thread.delete("Task no longer exists").then(
                            () => removed++,
                            () => failed++
                        );
                    }
                }
            } catch {
                // ignore fetchActive failure for inactive or inaccessible forums
            }
        }
        return { created, updated, removed, failed };
    }

    private async thread(shotId: string): Promise<ThreadChannel | null> {
        const threadId = this.threadsByShot.get(shotId);
        if (threadId === undefined) {
            return null;
        }
        const channel = await this.client.channels.fetch(threadId).catch(() => null);
        if (channel === null || !channel.isThread() || channel.guildId !== this.guildId) {
            this.threadsByShot.delete(shotId);
            this.shotsByThread.delete(threadId);
            return null;
        }
        return channel;
    }

    private remember(shotId: string, threadId: string): void {
        const previousThread = this.threadsByShot.get(shotId);
        if (previousThread !== undefined) {
            this.shotsByThread.delete(previousThread);
        }
        this.threadsByShot.set(shotId, threadId);
        this.shotsByThread.set(threadId, shotId);
    }

    private threadName(shot: ShotReference): string {
        return `${shot.code} - ${shot.title}`.slice(0, 100);
    }
}
