import {
    departmentDefinitions,
    EntryStatus,
    NotificationType,
    ReviewDecision,
    Role,
    ShotStatus,
    type ShotType,
    shotTypeToDepartment,
    type PlatformNotification
} from "@platform/contracts";
import {
    ButtonStyle,
    ChannelType,
    WebhookClient,
    type Client,
    type Collection,
    type ContainerBuilder,
    type SendableChannels,
    type Webhook
} from "discord.js";
import type { Logger } from "pino";
import type { PlatformApiClient } from "../Api/PlatformApiClient.js";
import { BoundRole, ChannelPurpose, type SettingsStore } from "../State/SettingsStore.js";
import { resolveBotAvatarUrl } from "../Discord/BotAvatar.js";
import { Accent, actionButton, buttons, capitalize, divider, message, panel, person, plain, quote, when } from "../Discord/Ui.js";
import { discordRestOptions, isSafeDiscordWebhookUrl } from "../Discord/Rest.js";
import { renderNotification } from "../Views/NotificationViews.js";
import { reviewCard, threadUpdate } from "../Views/TaskViews.js";
import { normalizeName, syncMemberStudioRoles } from "./StudioRoles.js";
import type { TaskForum } from "./TaskForum.js";

export interface WebhookEndpoints {
    readonly telemetry?: string;
    readonly moderationLogs?: string;
    readonly rules?: string;
    readonly taskLogs?: string;
    readonly votingLogs?: string;
    readonly userLogs?: string;
    readonly securityAlerts?: string;
    readonly systemLogs?: string;
}

function collectDiscordIds(notification: PlatformNotification): string[] {
    const ids: (string | null | undefined)[] = [];
    const record = notification as Record<string, unknown>;
    for (const key of ["voter", "user", "actor", "author", "claimant", "contributor", "reviewer"]) {
        const value = record[key];
        if (value !== null && typeof value === "object" && "discordId" in value) {
            ids.push((value as { discordId?: string | null }).discordId);
        }
    }
    return ids.filter((id): id is string => typeof id === "string" && id.length > 0);
}

export class NotificationDispatcher {
    private readonly webhookClients: Partial<Record<ChannelPurpose, WebhookClient>> = {};
    private readonly departmentLogsWebhooks = new Map<string, WebhookClient>();
    private lastDeptSync = 0;

    public constructor(
        private readonly client: Client,
        private readonly guildId: string,
        private readonly settings: SettingsStore,
        private readonly forum: TaskForum,
        private readonly logger: Logger,
        webhooks: WebhookEndpoints = {},
        private readonly api?: PlatformApiClient,
        private readonly webAppUrl?: string
    ) {
        // bypass node 24 undici symbol headers crash
        const webhookOptions = discordRestOptions;
        const mapping: [ChannelPurpose, string | undefined][] = [
            [ChannelPurpose.Telemetry, webhooks.telemetry ?? settings.webhook("telemetry")],
            [ChannelPurpose.ModerationLogs, webhooks.moderationLogs ?? settings.webhook("moderationLogs")],
            [ChannelPurpose.TaskLogs, webhooks.taskLogs ?? settings.webhook("taskLogs")],
            [ChannelPurpose.VotingLogs, webhooks.votingLogs ?? settings.webhook("votingLogs")],
            [ChannelPurpose.UserLogs, webhooks.userLogs ?? settings.webhook("userLogs")],
            [ChannelPurpose.SecurityAlerts, webhooks.securityAlerts ?? settings.webhook("securityAlerts")],
            [ChannelPurpose.SystemLogs, webhooks.systemLogs ?? settings.webhook("systemLogs")]
        ];
        for (const [purpose, url] of mapping) {
            if (url && isSafeDiscordWebhookUrl(url)) {
                this.webhookClients[purpose] = new WebhookClient({ url }, webhookOptions);
            }
        }
    }

    public async getLogsWebhookForDeptSlug(deptSlug: string): Promise<WebhookClient | null> {
        const cached = this.departmentLogsWebhooks.get(deptSlug);
        if (cached !== undefined && Date.now() - this.lastDeptSync < 60_000) {
            return cached;
        }
        if (this.api !== undefined) {
            try {
                const depts = await this.api.listDepartments();
                for (const dept of depts) {
                    if (dept.discordLogsWebhookUrl && isSafeDiscordWebhookUrl(dept.discordLogsWebhookUrl)) {
                        this.departmentLogsWebhooks.set(
                            dept.slug,
                            new WebhookClient({ url: dept.discordLogsWebhookUrl }, discordRestOptions)
                        );
                    }
                }
                this.lastDeptSync = Date.now();
                return this.departmentLogsWebhooks.get(deptSlug) ?? null;
            } catch (err: unknown) {
                this.logger.warn({ err }, "failed to fetch department webhooks for task notification");
            }
        }
        const fallbackUrl = this.settings.webhook(`${deptSlug}-logs`) ?? this.settings.webhook(deptSlug);
        if (fallbackUrl && isSafeDiscordWebhookUrl(fallbackUrl)) {
            const client = new WebhookClient({ url: fallbackUrl }, discordRestOptions);
            this.departmentLogsWebhooks.set(deptSlug, client);
            return client;
        }
        return null;
    }

    private displayNameFor(purpose: ChannelPurpose): string {
        switch (purpose) {
            case ChannelPurpose.Announcements:
                return "Studio Announcements";
            case ChannelPurpose.ProductionAnnouncements:
                return "Production Announcements";
            case ChannelPurpose.Telemetry:
            case ChannelPurpose.SecurityAlerts:
                return "Stairway Security";
            case ChannelPurpose.ModerationLogs:
                return "Studio Moderation";
            case ChannelPurpose.TaskLogs:
                return "Stairway Tasks";
            case ChannelPurpose.VotingLogs:
                return "Stairway Voting";
            case ChannelPurpose.UserLogs:
                return "Stairway Users";
            case ChannelPurpose.SystemLogs:
                return "Stairway System";
            default:
                return "Project Stairway";
        }
    }

    private departmentWebhookNameBySlug(deptSlug: string): string {
        const dept = departmentDefinitions.find((d) => (d.slug as string) === deptSlug);
        return dept !== undefined ? `Project Stairway ${dept.name}` : "Project Stairway Tasks";
    }

    private avatarUrl(): string | undefined {
        return resolveBotAvatarUrl(this.client);
    }

    private async sendDepartmentLogBySlug(deptSlug: string, panelContent: ContainerBuilder, failureMessage: string): Promise<void> {
        const hook = await this.getLogsWebhookForDeptSlug(deptSlug);
        if (hook === null) {
            return;
        }
        await hook
            .send({
                ...message(panelContent),
                username: this.departmentWebhookNameBySlug(deptSlug),
                avatarURL: this.avatarUrl()
            })
            .catch((err: unknown) => {
                this.logger.warn({ err }, failureMessage);
            });
    }

    private async sendDepartmentLog(
        shotType: ShotType | null | undefined,
        panelContent: ContainerBuilder,
        failureMessage: string
    ): Promise<void> {
        if (!shotType) {
            return;
        }
        const deptSlug = shotTypeToDepartment[shotType];
        if (!deptSlug) {
            return;
        }
        await this.sendDepartmentLogBySlug(deptSlug, panelContent, failureMessage);
    }

    private async resolveWebhook(purpose: ChannelPurpose, channel: SendableChannels | null): Promise<WebhookClient | null> {
        const cached = this.webhookClients[purpose];
        if (cached !== undefined) {
            return cached;
        }
        const configuredUrl =
            this.settings.webhook(purpose) ??
            this.settings.webhook(purpose.toLowerCase()) ??
            (purpose === ChannelPurpose.ProductionAnnouncements ? this.settings.webhook("production-announcements") : undefined);
        if (configuredUrl && isSafeDiscordWebhookUrl(configuredUrl)) {
            const client = new WebhookClient({ url: configuredUrl }, discordRestOptions);
            this.webhookClients[purpose] = client;
            return client;
        }
        if (channel !== null) {
            const created = await this.getOrCreateWebhook(channel, purpose);
            if (created !== null) {
                return created;
            }
        }
        if (
            purpose === ChannelPurpose.SecurityAlerts ||
            purpose === ChannelPurpose.VotingLogs ||
            purpose === ChannelPurpose.TaskLogs ||
            purpose === ChannelPurpose.UserLogs ||
            purpose === ChannelPurpose.SystemLogs
        ) {
            if (this.webhookClients[ChannelPurpose.Telemetry] !== undefined) {
                return this.webhookClients[ChannelPurpose.Telemetry];
            }
            if (this.webhookClients[ChannelPurpose.SecurityAlerts] !== undefined) {
                return this.webhookClients[ChannelPurpose.SecurityAlerts];
            }
            const fallbackPurpose = purpose === ChannelPurpose.SecurityAlerts ? ChannelPurpose.Telemetry : ChannelPurpose.SecurityAlerts;
            const fallbackChannel = await this.channel(fallbackPurpose);
            if (fallbackChannel !== null && fallbackChannel !== channel) {
                const fallbackClient = await this.resolveWebhook(fallbackPurpose, fallbackChannel);
                if (fallbackClient !== null) {
                    return fallbackClient;
                }
            }
        }
        return null;
    }

    private async getOrCreateWebhook(channel: unknown, purpose: ChannelPurpose): Promise<WebhookClient | null> {
        const cached = this.webhookClients[purpose];
        if (cached !== undefined) {
            return cached;
        }
        const configuredUrl = this.settings.webhook(purpose);
        if (configuredUrl && isSafeDiscordWebhookUrl(configuredUrl)) {
            const client = new WebhookClient({ url: configuredUrl }, discordRestOptions);
            this.webhookClients[purpose] = client;
            return client;
        }
        const ch = channel as {
            id?: string;
            name?: string;
            guild?: { fetchWebhooks?: () => Promise<Collection<string, Webhook>> };
            fetchWebhooks?: () => Promise<Collection<string, Webhook>>;
            createWebhook?: (options: { name: string }) => Promise<Webhook>;
        };
        const isTelemetryChannel = ch.name === "telemetry-alerts" || purpose === ChannelPurpose.Telemetry;
        const targetName = isTelemetryChannel ? "Project Stairway Telemetry" : this.displayNameFor(purpose);
        const editPayload: { name: string } = { name: targetName };
        if (typeof ch.fetchWebhooks === "function") {
            try {
                const webhooks = await ch.fetchWebhooks();
                const existing = webhooks.find((w) => typeof w.url === "string" && isSafeDiscordWebhookUrl(w.url));
                if (existing?.url) {
                    if (typeof existing.edit === "function") {
                        // align existing webhook entity label and avatar with stairway brand
                        existing.edit(editPayload).catch(() => undefined);
                    }
                    const client = new WebhookClient({ url: existing.url }, discordRestOptions);
                    this.webhookClients[purpose] = client;
                    void this.settings.update((s) => {
                        s.webhooks[purpose] = existing.url;
                    });
                    return client;
                }
                if (typeof ch.createWebhook === "function") {
                    const created = await ch.createWebhook(editPayload);
                    if (created?.url && isSafeDiscordWebhookUrl(created.url)) {
                        const client = new WebhookClient({ url: created.url }, discordRestOptions);
                        this.webhookClients[purpose] = client;
                        void this.settings.update((s) => {
                            s.webhooks[purpose] = created.url;
                        });
                        return client;
                    }
                }
            } catch (err: unknown) {
                this.logger.warn({ err, purpose }, "failed to auto-discover or create webhook for channel");
            }
        }
        if (ch.id && typeof ch.guild?.fetchWebhooks === "function") {
            try {
                const guildWebhooks = await ch.guild.fetchWebhooks();
                const match = guildWebhooks.find(
                    (w) => w.channelId === ch.id && typeof w.url === "string" && isSafeDiscordWebhookUrl(w.url)
                );
                if (match?.url) {
                    const client = new WebhookClient({ url: match.url }, discordRestOptions);
                    this.webhookClients[purpose] = client;
                    void this.settings.update((s) => {
                        s.webhooks[purpose] = match.url;
                    });
                    return client;
                }
            } catch {
                // ignore guild webhook fetch error
            }
        }
        return null;
    }

    public async handle(notification: PlatformNotification): Promise<void> {
        await this.applySideEffects(notification).catch((error: unknown) => {
            this.logger.warn({ err: error, type: notification.type }, "discord side effect failed");
        });
        const memberIds = await this.resolveMembers(notification);
        const context = {
            threadFor: (shotId: string) => this.forum.threadFor(shotId),
            isMember: (discordId: string) => memberIds.has(discordId),
            webAppUrl: this.webAppUrl
        };
        for (const rendered of renderNotification(notification, context)) {
            const channel = await this.channel(rendered.purpose);
            const webhook = await this.resolveWebhook(rendered.purpose, channel);
            if (webhook !== null) {
                try {
                    await webhook.send({
                        flags: rendered.message.flags,
                        components: rendered.message.components,
                        allowedMentions: rendered.message.allowedMentions,
                        withComponents: true,
                        username:
                            webhook === this.webhookClients[ChannelPurpose.Telemetry] ||
                            (channel !== null && (channel as { name?: string }).name === "telemetry-alerts")
                                ? "Project Stairway Telemetry"
                                : this.displayNameFor(rendered.purpose),
                        avatarURL: this.avatarUrl()
                    });
                    continue;
                } catch (error: unknown) {
                    this.logger.warn({ err: error, purpose: rendered.purpose }, "webhook dispatch failed");
                }
            } else if (channel !== null) {
                // telemetry, alerts, and logs must never post under bot user identity
                const webhookOnlyPurposes = new Set([
                    ChannelPurpose.Telemetry,
                    ChannelPurpose.SecurityAlerts,
                    ChannelPurpose.ModerationLogs,
                    ChannelPurpose.TaskLogs,
                    ChannelPurpose.VotingLogs,
                    ChannelPurpose.UserLogs,
                    ChannelPurpose.SystemLogs
                ]);
                if (!webhookOnlyPurposes.has(rendered.purpose)) {
                    await channel.send(rendered.message);
                } else {
                    this.logger.warn(
                        { purpose: rendered.purpose, type: notification.type, channelId: (channel as { id?: string }).id },
                        "dropped notification: webhook required for staff logging route but could not be resolved"
                    );
                }
            } else {
                this.logger.warn(
                    { purpose: rendered.purpose, type: notification.type },
                    "dropped notification: channel and webhook unresolved"
                );
            }
        }
    }

    private async resolveMembers(notification: PlatformNotification): Promise<Set<string>> {
        const ids = collectDiscordIds(notification);
        if (ids.length === 0) {
            return new Set();
        }
        const guild = await this.client.guilds.fetch(this.guildId).catch(() => null);
        if (guild === null) {
            return new Set();
        }
        const memberIds = new Set<string>();
        await Promise.all(
            ids.map(async (id) => {
                if (guild.members.cache?.has(id)) {
                    memberIds.add(id);
                    return;
                }
                const member = await guild.members.fetch(id).catch(() => null);
                if (member !== null) {
                    memberIds.add(id);
                }
            })
        );
        return memberIds;
    }

    private async applySideEffects(notification: PlatformNotification): Promise<void> {
        switch (notification.type) {
            case NotificationType.ShotCreated: {
                await this.forum.ensureThreadFor(notification.shot.id);
                await this.sendDepartmentLog(
                    notification.shot.shotType,
                    panel(
                        Accent.Info,
                        "**Task Created**",
                        `**${plain(notification.shot.code)} - ${plain(notification.shot.title)}**\nDifficulty: ${capitalize(notification.shot.difficulty)} | Scene: ${notification.shot.sceneNumber}`
                    ),
                    "failed to post task created to department logs"
                );
                return;
            }
            case NotificationType.ShotUpdated:
                await this.forum.rename(notification.shot);
                return;
            case NotificationType.ShotDeleted:
                await this.forum.remove(notification.shot);
                return;
            case NotificationType.ShotClaimed: {
                await this.forum.setStatus(notification.shot.id, ShotStatus.Claimed);
                await this.forum.post(notification.shot.id, threadUpdate(notification));
                await this.sendDepartmentLog(
                    notification.shot.shotType,
                    panel(
                        Accent.Info,
                        "**Task Claimed**",
                        `**${plain(notification.shot.code)} - ${plain(notification.shot.title)}**\nClaimed by ${person(notification.claimant)}.\nDue: ${when(notification.deadlineAt, "f")} (${when(notification.deadlineAt)}).`
                    ),
                    "failed to post task claimed to department logs"
                );
                return;
            }
            case NotificationType.ShotReleased: {
                await this.forum.setStatus(notification.shot.id, ShotStatus.Available);
                await this.forum.post(notification.shot.id, threadUpdate(notification));
                const reasonLine = notification.reason ? `\n> ${plain(notification.reason)}` : "";
                await this.sendDepartmentLog(
                    notification.shot.shotType,
                    panel(
                        Accent.Warning,
                        "**Task Released**",
                        `**${plain(notification.shot.code)} - ${plain(notification.shot.title)}**\nReleased by ${person(notification.actor)}. The task is open again.${reasonLine}`
                    ),
                    "failed to post task released to department logs"
                );
                return;
            }
            case NotificationType.ShotExpired: {
                await this.forum.setStatus(notification.shot.id, ShotStatus.Available);
                await this.forum.post(notification.shot.id, threadUpdate(notification));
                const who = notification.claimant ? ` Claim by ${person(notification.claimant)} expired.` : "";
                await this.sendDepartmentLog(
                    notification.shot.shotType,
                    panel(
                        Accent.Warning,
                        "**Task Claim Expired**",
                        `**${plain(notification.shot.code)} - ${plain(notification.shot.title)}**\n${who} The task is open again.`
                    ),
                    "failed to post task expired to department logs"
                );
                return;
            }
            case NotificationType.SubmissionCreated: {
                await this.forum.setStatus(notification.shot.id, ShotStatus.Submitted);
                await this.forum.post(notification.shot.id, threadUpdate(notification));
                const reviews = await this.channel(ChannelPurpose.TaskSubmissions);
                await reviews?.send(reviewCard(notification, this.forum.threadFor(notification.shot.id)));
                await this.sendDepartmentLog(
                    notification.shot.shotType,
                    panel(
                        Accent.Info,
                        "**Deliverable Submitted**",
                        `**${plain(notification.shot.code)} - ${plain(notification.shot.title)}** (v${notification.version})\nSubmitted by ${person(notification.contributor)} for supervisor review.`
                    ),
                    "failed to post submission created to department logs"
                );
                return;
            }
            case NotificationType.SubmissionReviewed: {
                const approved = notification.decision === ReviewDecision.Approved;
                await this.forum.post(notification.shot.id, threadUpdate(notification));
                await this.forum.setStatus(notification.shot.id, approved ? ShotStatus.Approved : ShotStatus.Claimed);
                const noteLine = notification.notes ? `\n> ${plain(notification.notes)}` : "";
                await this.sendDepartmentLog(
                    notification.shot.shotType,
                    panel(
                        approved ? Accent.Success : Accent.Warning,
                        approved ? "**Deliverable Approved**" : "**Changes Requested**",
                        `**${plain(notification.shot.code)} - ${plain(notification.shot.title)}** (v${notification.version})\nReviewed by ${person(notification.reviewer)}.${noteLine}`
                    ),
                    "failed to post submission review to department logs"
                );
                if (notification.contributor.discordId !== null) {
                    try {
                        const user = await this.client.users.fetch(notification.contributor.discordId);
                        const note = notification.notes ? `\n\n> ${plain(notification.notes)}` : "";
                        if (approved) {
                            await user.send(
                                message(
                                    panel(
                                        Accent.Success,
                                        `**Your deliverable has been approved!**`,
                                        `Your submission for **${plain(notification.shot.code)} - ${plain(notification.shot.title)}** (v${notification.version}) was approved by ${person(notification.reviewer, false)}.${note}`
                                    )
                                )
                            );
                        } else {
                            await user.send(
                                message(
                                    panel(
                                        Accent.Warning,
                                        `**Changes requested on your deliverable**`,
                                        `Your submission for **${plain(notification.shot.code)} - ${plain(notification.shot.title)}** (v${notification.version}) was reviewed by ${person(notification.reviewer, false)} with changes requested.${note}\n\n-# Upload a new version with /submit-task when ready.`
                                    )
                                )
                            );
                        }
                    } catch (error: unknown) {
                        this.logger.warn(
                            { err: error, discordId: notification.contributor.discordId },
                            "failed to DM contributor on submission review"
                        );
                    }
                }
                return;
            }
            case NotificationType.UserBlacklisted:
                if (notification.user.discordId !== null) {
                    const guild = await this.client.guilds.fetch(this.guildId).catch(() => null);
                    if (guild !== null) {
                        await guild.members
                            .ban(notification.user.discordId, {
                                reason: (notification.reason ?? "Blacklisted on platform").slice(0, 500)
                            })
                            .catch((error: unknown) => {
                                this.logger.warn(
                                    { err: error, discordId: notification.user.discordId },
                                    "failed to ban blacklisted member"
                                );
                            });
                    }
                }
                return;
            case NotificationType.UserReinstated:
                if (notification.user.discordId !== null) {
                    const guild = await this.client.guilds.fetch(this.guildId).catch(() => null);
                    if (guild !== null) {
                        await guild.bans.remove(notification.user.discordId, "Reinstated on platform").catch((error: unknown) => {
                            this.logger.warn({ err: error, discordId: notification.user.discordId }, "failed to unban reinstated member");
                        });
                    }
                }
                return;
            case NotificationType.UserRoleChanged: {
                if (notification.user.discordId !== null) {
                    const guild = await this.client.guilds.fetch(this.guildId).catch(() => null);
                    if (guild !== null) {
                        const member = await guild.members.fetch(notification.user.discordId).catch(() => null);
                        if (member !== null) {
                            await syncMemberStudioRoles(member, notification.role, notification.specialties, "Platform role updated").catch(
                                (error: unknown) => {
                                    this.logger.warn(
                                        { err: error, discordId: notification.user.discordId },
                                        "failed to sync member studio roles"
                                    );
                                }
                            );
                        }
                    }
                }
                return;
            }
            case NotificationType.ContributorPromoted:
                if (notification.user.discordId !== null) {
                    const guild = await this.client.guilds.fetch(this.guildId).catch(() => null);
                    if (guild !== null) {
                        const member = await guild.members.fetch(notification.user.discordId).catch(() => null);
                        if (member !== null) {
                            await syncMemberStudioRoles(
                                member,
                                Role.SeniorContributor,
                                notification.specialties,
                                "Promoted to senior contributor"
                            ).catch((error: unknown) => {
                                this.logger.warn(
                                    { err: error, discordId: notification.user.discordId },
                                    "failed to sync member studio roles"
                                );
                            });
                        }
                    }
                }
                return;
            case NotificationType.EntryStatusChanged:
                if (
                    notification.status === EntryStatus.Approved &&
                    notification.author !== null &&
                    notification.author.discordId !== null
                ) {
                    await this.grantRole(
                        notification.author.discordId,
                        BoundRole.Contributor,
                        `Entry "${notification.entry.title}" approved`
                    );
                    try {
                        const user = await this.client.users.fetch(notification.author.discordId);
                        await user.send(
                            message(
                                panel(
                                    Accent.Success,
                                    `**Your entry has been approved!**`,
                                    `Your submission **${plain(notification.entry.title)}** for **${plain(notification.round.title)}** has been approved and is now on the ballot.`
                                )
                            )
                        );
                    } catch (error: unknown) {
                        this.logger.warn({ err: error, discordId: notification.author.discordId }, "failed to DM user on entry approval");
                    }
                }
                return;
            case NotificationType.DocumentUpdated: {
                // manual rules channel is maintained by server admins; skip automated webhook/bot sync
                return;
            }
            case NotificationType.WorkspaceUploadRequested: {
                const sizeMb = (notification.totalBytes / (1024 * 1024)).toFixed(1);
                const shotLabel = notification.shot ? `\nShot: **${plain(notification.shot.code)}**` : "";
                const noteLine = notification.note ? `\n\n${quote(notification.note, 300)}` : "";
                const pathLines =
                    notification.previewPaths.length > 0
                        ? `\n\n**Files (${notification.fileCount}):**\n${notification.previewPaths.map((p) => `- \`${plain(p, 110)}\``).join("\n")}`
                        : "";
                const container = panel(
                    Accent.Warning,
                    `**Large Workspace Upload Request (${sizeMb} MB)**`,
                    `Requester: ${person(notification.requester, false)}\n` +
                        `Department: **${plain(notification.departmentName)}**` +
                        shotLabel +
                        pathLines +
                        noteLine +
                        `\n\nReview online: ${this.webAppUrl}/studio/reviews?tab=uploads`,
                    divider(),
                    buttons(
                        actionButton(`ws-upload:approve:${notification.requestId}`, "Approve Upload", ButtonStyle.Success),
                        actionButton(`ws-upload:deny:${notification.requestId}`, "Deny", ButtonStyle.Danger)
                    )
                );
                const payload = message(container);

                let delivered = 0;
                for (const approverId of notification.approverDiscordIds) {
                    try {
                        const approver = await this.client.users.fetch(approverId);
                        await approver.send(payload);
                        delivered += 1;
                    } catch (error: unknown) {
                        this.logger.warn(
                            { err: error, approverId, requestId: notification.requestId },
                            "failed to DM supervisor for large workspace upload request"
                        );
                    }
                }
                if (delivered === 0) {
                    await this.sendDepartmentLogBySlug(
                        notification.departmentSlug,
                        container,
                        "failed to send fallback department log for workspace upload request"
                    );
                }
                return;
            }
            case NotificationType.WorkspaceUploadDecided: {
                if (notification.requester.discordId !== null) {
                    try {
                        const requester = await this.client.users.fetch(notification.requester.discordId);
                        const approved = notification.decision === "approved";
                        const sizeMb = (notification.totalBytes / (1024 * 1024)).toFixed(1);
                        const noteLine = notification.note ? `\n\n> ${plain(notification.note, 300)}` : "";
                        await requester.send(
                            message(
                                panel(
                                    approved ? Accent.Success : Accent.Danger,
                                    approved
                                        ? `**Workspace Upload Approved (${sizeMb} MB)**`
                                        : `**Workspace Upload Denied (${sizeMb} MB)**`,
                                    approved
                                        ? `Your upload request in \`${notification.departmentSlug}\` was **approved** by ${person(notification.reviewer, false)}. Return to the Blender add-on or web files page to push your changes.${noteLine}`
                                        : `Your upload request in \`${notification.departmentSlug}\` was **denied** by ${person(notification.reviewer, false)}.${noteLine}`
                                )
                            )
                        );
                    } catch (error: unknown) {
                        this.logger.warn(
                            { err: error, requesterDiscordId: notification.requester.discordId, requestId: notification.requestId },
                            "failed to DM requester on workspace upload decision"
                        );
                    }
                }
                return;
            }
            default:
                return;
        }
    }

    private async grantRole(discordId: string, role: BoundRole, reason: string): Promise<void> {
        const roleId = this.settings.role(role);
        if (roleId === undefined) {
            return;
        }
        const guild = await this.client.guilds.fetch(this.guildId);
        const member = await guild.members.fetch(discordId).catch(() => null);
        if (member !== null && !member.roles.cache.has(roleId)) {
            await member.roles.add(roleId, reason.slice(0, 400));
        }
    }

    private async channel(purpose: ChannelPurpose): Promise<SendableChannels | null> {
        // check direct configuration in settings first
        const directId = this.settings.rawChannel(purpose);
        if (directId !== undefined) {
            const directChannel = await this.client.channels.fetch(directId).catch(() => null);
            if (
                directChannel !== null &&
                directChannel.isSendable() &&
                !directChannel.isDMBased() &&
                directChannel.guildId === this.guildId
            ) {
                return directChannel;
            }
        }

        // auto-discover dedicated channel by alias on live guild
        const guild = this.client.guilds?.cache?.get?.(this.guildId) ?? (await this.client.guilds?.fetch?.(this.guildId).catch(() => null));
        if (guild !== null && guild !== undefined) {
            const fetched = typeof guild.channels?.fetch === "function" ? await guild.channels.fetch().catch(() => null) : null;
            const channelCollection = fetched ?? guild.channels?.cache;
            if (channelCollection !== undefined && channelCollection !== null) {
                const purposeAliases: Record<string, readonly string[]> = {
                    [ChannelPurpose.Announcements]: ["announcements", "announcement", "studio-announcements"],
                    [ChannelPurpose.ProductionAnnouncements]: ["production-announcements", "production-news", "contributor-announcements"],
                    [ChannelPurpose.Telemetry]: ["telemetry-alerts", "telemetry", "security-alerts", "bot-alerts", "alerts"],
                    [ChannelPurpose.SecurityAlerts]: ["security-alerts", "telemetry-alerts", "telemetry", "bot-alerts", "alerts"],
                    [ChannelPurpose.ModerationLogs]: ["moderation-logs", "mod-logs", "supervisor-logs", "mod-log"],
                    [ChannelPurpose.TaskLogs]: ["task-logs", "tasks-logs", "tasks", "grabbox-logs"],
                    [ChannelPurpose.VotingLogs]: ["voting-logs", "vote-logs", "voting"],
                    [ChannelPurpose.UserLogs]: ["user-logs", "users-logs", "role-logs", "users"],
                    [ChannelPurpose.SystemLogs]: ["system-logs", "pipeline-logs", "system"]
                };
                const aliases = purposeAliases[purpose] ?? [purpose.toLowerCase()];
                for (const raw of channelCollection.values()) {
                    if (raw === null || raw === undefined) {
                        continue;
                    }
                    const ch = raw as unknown as {
                        id: string;
                        name: string;
                        guildId?: string;
                        isTextBased?: () => boolean;
                        isDMBased?: () => boolean;
                        isSendable?: () => boolean;
                        type?: number;
                    };
                    const isText = typeof ch.isTextBased === "function" ? ch.isTextBased() : ch.type === ChannelType.GuildText;
                    const notDm = typeof ch.isDMBased === "function" ? !ch.isDMBased() : true;
                    if (isText && notDm && aliases.some((alias) => normalizeName(alias) === normalizeName(ch.name))) {
                        void this.settings.update((s) => {
                            s.channels[purpose] = ch.id;
                        });
                        const sendable = ch as unknown as SendableChannels;
                        if (
                            typeof sendable.isSendable === "function" &&
                            sendable.isSendable() &&
                            (typeof sendable.isDMBased !== "function" || !sendable.isDMBased()) &&
                            "guildId" in sendable &&
                            sendable.guildId === this.guildId
                        ) {
                            return sendable;
                        }
                    }
                }
            }
        }

        // fallback to parent / telemetry / security alerts channel
        const fallbackId = this.settings.channel(purpose);
        if (fallbackId !== undefined && fallbackId !== directId) {
            const fallbackChannel = await this.client.channels.fetch(fallbackId).catch(() => null);
            if (
                fallbackChannel !== null &&
                fallbackChannel.isSendable() &&
                !fallbackChannel.isDMBased() &&
                fallbackChannel.guildId === this.guildId
            ) {
                return fallbackChannel;
            }
        }

        return null;
    }

    public async sendStaffTestProbe(targetPurpose?: ChannelPurpose): Promise<{ name: string; success: boolean; error?: string }[]> {
        const allPurposes: [ChannelPurpose, string][] = [
            [ChannelPurpose.TaskLogs, "#task-logs"],
            [ChannelPurpose.VotingLogs, "#voting-logs"],
            [ChannelPurpose.UserLogs, "#user-logs"],
            [ChannelPurpose.SecurityAlerts, "#security-alerts"],
            [ChannelPurpose.SystemLogs, "#system-logs"],
            [ChannelPurpose.ModerationLogs, "#moderation-logs"]
        ];

        const testPurposes = targetPurpose !== undefined ? allPurposes.filter(([purpose]) => purpose === targetPurpose) : allPurposes;

        const testContent = message(panel(Accent.Info, "### test", "Verification probe across staff logging channels."));

        const results: { name: string; success: boolean; error?: string }[] = [];

        for (const [purpose, label] of testPurposes) {
            try {
                const channel = await this.channel(purpose);
                const webhook = await this.resolveWebhook(purpose, channel);
                if (webhook !== null) {
                    await webhook.send({
                        flags: testContent.flags,
                        components: testContent.components,
                        allowedMentions: { parse: [] },
                        withComponents: true,
                        username: this.displayNameFor(purpose),
                        avatarURL: this.avatarUrl()
                    });
                    results.push({ name: label, success: true });
                } else {
                    results.push({ name: label, success: false, error: "Webhook or channel unconfigured" });
                }
            } catch (err: unknown) {
                const errMsg = err instanceof Error ? err.message : "Dispatch failed";
                results.push({ name: label, success: false, error: errMsg });
            }
        }

        return results;
    }
}
