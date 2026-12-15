import { NotificationType, Role } from "@platform/contracts";
import { ActivityType, AuditLogEvent, Client, Events, GatewayIntentBits, REST, Routes, type SendableChannels } from "discord.js";
import { NotificationConsumer } from "./Api/NotificationConsumer.js";
import { PlatformApiClient } from "./Api/PlatformApiClient.js";
import type { BotContext } from "./Commands/Command.js";
import { createLogger } from "./Common/Logger.js";
import { ConfigurationError, loadBotConfiguration } from "./Configuration/BotConfiguration.js";
import { Accent, card } from "./Discord/Ui.js";
import { roleOverrideBlockedCard, roleOverrideBlockedDm } from "./Views/NotificationViews.js";
import { discordRest, discordRestOptions } from "./Discord/Rest.js";
import { InteractionRouter, slashCommands } from "./Interactions/InteractionRouter.js";
import { NotificationDispatcher } from "./Services/NotificationDispatcher.js";
import { ReminderScheduler } from "./Services/ReminderScheduler.js";
import { RoleReconciliationService } from "./Services/RoleReconciliationService.js";
import { RoleSyncScheduler } from "./Services/RoleSyncScheduler.js";
import { ProfanityFilter } from "./Services/ProfanityFilter.js";
import { ServerProvisioner } from "./Services/ServerProvisioner.js";
import { isStudioOrLegacyRole, recentlyManagedMemberIds, syncMemberStudioRoles } from "./Services/StudioRoles.js";
import { TaskForum } from "./Services/TaskForum.js";
import { TicketDesk } from "./Services/TicketDesk.js";
import { CrewCheckIns } from "./Services/CrewCheckIns.js";
import { ReminderStore } from "./State/ReminderStore.js";
import { ChannelPurpose, SettingsStore } from "./State/SettingsStore.js";
import { WarningStore } from "./State/WarningStore.js";
import { LeaderLease, leaseHolderFrom } from "./Services/LeaderLease.js";

async function main(): Promise<void> {
    const configuration = loadBotConfiguration();
    const logger = createLogger(configuration.logLevel, configuration.logFormat === "pretty");
    const api = new PlatformApiClient(configuration.apiBaseUrl, configuration.serviceToken, logger);
    const leadership = new LeaderLease(
        api,
        { name: "discord-bot", holder: leaseHolderFrom(process.env.HOSTNAME), ttlSeconds: configuration.leaderLeaseSeconds },
        logger,
        () => process.exit(1)
    );
    await leadership.acquire();
    const settings = new SettingsStore(configuration.dataDirectory, api, configuration.guildId);
    await settings.load();

    const warnings = new WarningStore(configuration.dataDirectory, api);
    await warnings.load();

    const client = new Client({
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMembers,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.MessageContent
        ],
        ...discordRestOptions
    });
    const forum = new TaskForum(client, configuration.guildId, settings, api, logger, configuration.webAppUrl);
    const webhookUrls = {
        telemetry: configuration.telemetryWebhookUrl ?? settings.webhook("telemetry"),
        securityAlerts: settings.webhook("securityAlerts") ?? settings.webhook("telemetry"),
        moderationLogs: configuration.moderationLogsWebhookUrl ?? settings.webhook("moderationLogs"),
        taskLogs: settings.webhook("taskLogs"),
        votingLogs: settings.webhook("votingLogs"),
        userLogs: settings.webhook("userLogs"),
        systemLogs: settings.webhook("systemLogs")
    };
    const dispatcher = new NotificationDispatcher(
        client,
        configuration.guildId,
        settings,
        forum,
        logger,
        webhookUrls,
        api,
        configuration.webAppUrl
    );
    const tickets = new TicketDesk(client, configuration.guildId, api, logger, configuration.webAppUrl);
    const checkIns = new CrewCheckIns(client, configuration.guildId, api, logger, configuration.webAppUrl);
    const consumer = new NotificationConsumer(
        api,
        settings,
        (notification) => {
            if (notification.type === NotificationType.TicketConfigUpdated) {
                return tickets.onConfigChanged(notification);
            }
            if (notification.type === NotificationType.TicketActivity) {
                return tickets.handleActivity(notification);
            }
            if (notification.type === NotificationType.FeedbackSurveyOpened) {
                return checkIns.opened(notification.surveyId);
            }
            if (notification.type === NotificationType.FeedbackSurveyClosed) {
                return checkIns.closed(notification.surveyId);
            }
            if (notification.type === NotificationType.FeedbackOutcomeRecorded) {
                return checkIns.outcome(notification.surveyId);
            }
            return dispatcher.handle(notification);
        },
        logger
    );
    const provisioner = new ServerProvisioner(settings, logger, configuration.announcementsChannelId, api, webhookUrls);
    const reminders = new ReminderStore(configuration.dataDirectory);
    await reminders.load();
    const reminderScheduler = new ReminderScheduler(client, reminders, logger);
    const roleReconciler = new RoleReconciliationService(api, provisioner, settings, client, logger, configuration.webAppUrl);
    const roleScheduler = new RoleSyncScheduler(roleReconciler, configuration.guildId, client, logger);
    const profanityFilter = new ProfanityFilter(client, configuration.guildId, settings, warnings, logger, api, configuration.webAppUrl);
    const context: BotContext = {
        configuration,
        api,
        settings,
        forum,
        dispatcher,
        provisioner,
        consumer,
        reminders,
        reminderScheduler,
        roleReconciler,
        roleScheduler,
        warnings,
        profanityFilter,
        tickets,
        logger
    };
    const router = new InteractionRouter(context);

    await new REST({ version: "10", ...discordRest })
        .setToken(configuration.discordToken)
        .put(Routes.applicationGuildCommands(configuration.clientId, configuration.guildId), {
            body: slashCommands.map((command) => command.definition)
        });
    logger.info({ count: slashCommands.length }, "slash commands registered");

    client.once(Events.ClientReady, (ready) => {
        void (async (): Promise<void> => {
            logger.info({ user: ready.user.tag }, "connected to discord");
            ready.user.setPresence({ activities: [{ name: "voting rounds", type: ActivityType.Watching }], status: "online" });
            const guild = await ready.guilds.fetch(configuration.guildId).catch(() => null);
            if (guild === null) {
                logger.error({ guild: configuration.guildId }, "the bot is not a member of its configured server");
                return;
            }
            await provisioner.bindExisting(guild).catch((error: unknown) => {
                logger.warn({ err: error }, "failed to bind existing channels");
            });
            await forum.load().catch((error: unknown) => {
                logger.warn({ err: error }, "failed to load task thread bindings");
            });
            await tickets.start(guild).catch((error: unknown) => {
                logger.warn({ err: error }, "failed to start the ticket desk");
            });
            await checkIns.start();
            consumer.start();
            reminderScheduler.start();
            roleScheduler.start();
            profanityFilter.start();
            if (client.ws.ping >= 0) {
                void api.sendHeartbeat(client.ws.ping);
            }
            heartbeatTimer = setInterval(() => {
                if (client.ws.ping >= 0) {
                    void api.sendHeartbeat(client.ws.ping);
                }
            }, 10_000);
        })();
    });

    client.on(Events.InteractionCreate, (interaction) => {
        void router.route(interaction);
    });

    client.on(Events.MessageCreate, (msg) => {
        void profanityFilter.inspectMessage(msg);
        void tickets.recordMessage(msg);
    });

    client.on(Events.MessageUpdate, (_oldMsg, newMsg) => {
        void profanityFilter.inspectMessage(newMsg);
        void tickets.recordEdit(newMsg);
    });

    client.on(Events.MessageDelete, (msg) => {
        void tickets.recordDelete(msg);
    });

    client.on(Events.GuildMemberAdd, (member) => {
        void (async (): Promise<void> => {
            if (member.guild.id !== configuration.guildId) {
                return;
            }
            try {
                const user = await api.getUserByDiscordId(member.id);
                if (user?.isBlacklisted) {
                    await member.ban({ reason: (user.blacklistReason ?? "Blacklisted on platform").slice(0, 500) });
                    logger.info({ member: member.id }, "banned blacklisted member upon joining");
                    return;
                }
                tickets.scheduleDirectorySync(member.guild);
                if (user !== null) {
                    await syncMemberStudioRoles(member, user.role, user.specialties, "Member joined/rejoined");
                } else {
                    // auto-grant base member role to new joiners
                    await syncMemberStudioRoles(member, Role.Member, [], "New member joined Discord");
                }
            } catch (error: unknown) {
                logger.warn({ err: error, member: member.id }, "failed to handle member add");
            }
        })();
    });

    client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
        void (async (): Promise<void> => {
            if (newMember.guild.id !== configuration.guildId) {
                return;
            }

            // detect when timeout was removed via Discord client UI
            const wasTimedOut =
                oldMember.communicationDisabledUntilTimestamp !== null && oldMember.communicationDisabledUntilTimestamp > Date.now();
            const isNowTimedOut =
                newMember.communicationDisabledUntilTimestamp !== null && newMember.communicationDisabledUntilTimestamp > Date.now();

            if (wasTimedOut && !isNowTimedOut) {
                const record = warnings.getRecord(newMember.id);
                if (record !== undefined && record.offenceLevel > 0) {
                    const updated = warnings.stepDownStage(newMember.id);
                    logger.info(
                        { userId: newMember.id, newStage: updated.offenceLevel },
                        "timeout removed via Discord client, stepped down offence stage"
                    );

                    const modChannelId = settings.channel(ChannelPurpose.ModerationLogs);
                    if (modChannelId !== undefined) {
                        const ch = await client.channels.fetch(modChannelId).catch(() => null);
                        if (ch !== null && ch.isSendable() && !ch.isDMBased()) {
                            await (ch as SendableChannels)
                                .send(
                                    card(
                                        Accent.Cyan,
                                        [
                                            "## Timeout Removed in Discord Client",
                                            `**Member:** <@${newMember.id}>\n` +
                                                `**Status:** Built-in timeout removed. Offence level stepped down to Stage ${updated.offenceLevel}.\n` +
                                                "**Stage Warnings:** Reset to 0"
                                        ],
                                        { link: { label: "Manage People", url: `${configuration.webAppUrl}/studio/people` } }
                                    )
                                )
                                .catch(() => undefined);
                        }
                    }
                }
            }

            // revert manual discord studio role edits back to authoritative platform /people state
            const oldRoleIds = new Set(oldMember.roles.cache.keys());
            const newRoleIds = new Set(newMember.roles.cache.keys());
            const addedRoleIds = [...newRoleIds].filter((id) => !oldRoleIds.has(id));
            const removedRoleIds = [...oldRoleIds].filter((id) => !newRoleIds.has(id));

            if (addedRoleIds.length > 0 || removedRoleIds.length > 0) {
                const changedRoles = [...addedRoleIds, ...removedRoleIds]
                    .map((id) => newMember.guild.roles.cache.get(id) ?? oldMember.guild.roles.cache.get(id))
                    .filter((r) => r !== undefined && isStudioOrLegacyRole(r.name));

                if (changedRoles.length > 0) {
                    const lastBotSync = recentlyManagedMemberIds.get(newMember.id);
                    if (lastBotSync !== undefined && Date.now() - lastBotSync < 10000) {
                        return;
                    }

                    const auditLogs = await newMember.guild
                        .fetchAuditLogs({
                            type: AuditLogEvent.MemberRoleUpdate,
                            limit: 1
                        })
                        .catch(() => null);
                    const entry = auditLogs?.entries.first();
                    const isRecent = entry !== undefined && Date.now() - entry.createdTimestamp < 10000;
                    const isTargetMember = entry?.targetId === newMember.id;
                    if (isRecent && isTargetMember && entry.executorId === client.user?.id) {
                        return;
                    }

                    try {
                        const dbUser = await api.getUserByDiscordId(newMember.id);
                        const targetRole = dbUser?.role ?? Role.Member;
                        const targetSpecialties = dbUser?.specialties ?? [];
                        const syncResult = await syncMemberStudioRoles(
                            newMember,
                            targetRole,
                            targetSpecialties,
                            "Reverted manual Discord role edit; platform /people is authoritative",
                            { preserveAssignedRoles: false }
                        );
                        if (syncResult.modified) {
                            const actorUser = isRecent && isTargetMember ? (entry?.executor ?? null) : null;
                            if (actorUser !== null && !actorUser.bot) {
                                await actorUser.send(roleOverrideBlockedDm(newMember.id, configuration.webAppUrl)).catch(() => undefined);
                            }
                            const modChannelId = settings.channel(ChannelPurpose.ModerationLogs);
                            if (modChannelId !== undefined) {
                                const ch = await client.channels.fetch(modChannelId).catch(() => null);
                                if (ch !== null && ch.isSendable() && !ch.isDMBased()) {
                                    const summaryParts = [
                                        syncResult.removed.length > 0 ? `stripped ${syncResult.removed.length}` : null,
                                        syncResult.added.length > 0 ? `restored ${syncResult.added.length}` : null
                                    ].filter((part): part is string => part !== null);
                                    const summary = `Reverted to platform role **${targetRole}**${summaryParts.length > 0 ? ` (${summaryParts.join(", ")})` : ""}.`;
                                    await (ch as SendableChannels)
                                        .send(
                                            roleOverrideBlockedCard(newMember.id, actorUser?.id ?? null, summary, configuration.webAppUrl)
                                        )
                                        .catch(() => undefined);
                                }
                            }
                        }
                    } catch (err: unknown) {
                        logger.warn({ err, memberId: newMember.id }, "failed to revert manual discord role edit");
                    }
                }
            }
        })();
    });

    client.on(Events.ChannelCreate, (channel) => {
        tickets.scheduleDirectorySync(channel.guild);
    });
    client.on(Events.ChannelUpdate, (_previous, channel) => {
        if (!channel.isDMBased()) {
            tickets.scheduleDirectorySync(channel.guild);
        }
    });
    client.on(Events.ChannelDelete, (channel) => {
        if (!channel.isDMBased()) {
            tickets.scheduleDirectorySync(channel.guild);
        }
    });
    client.on(Events.GuildRoleCreate, (role) => {
        tickets.scheduleDirectorySync(role.guild);
    });
    client.on(Events.GuildRoleUpdate, (_previous, role) => {
        tickets.scheduleDirectorySync(role.guild);
    });
    client.on(Events.GuildMemberUpdate, (_previous, member) => {
        tickets.scheduleDirectorySync(member.guild);
    });
    client.on(Events.GuildMemberRemove, (member) => {
        tickets.scheduleDirectorySync(member.guild);
    });
    client.on(Events.GuildRoleDelete, (role) => {
        tickets.scheduleDirectorySync(role.guild);
    });

    client.on(Events.Error, (error) => {
        logger.error({ err: error }, "discord client error");
    });

    let heartbeatTimer: NodeJS.Timeout | undefined;
    let stopping = false;
    const shutdown = (signal: string): void => {
        if (stopping) {
            return;
        }
        stopping = true;
        logger.info({ signal }, "shutting down");
        if (heartbeatTimer !== undefined) {
            clearInterval(heartbeatTimer);
        }
        consumer.stop();
        reminderScheduler.stop();
        roleScheduler.stop();
        profanityFilter.stop();
        tickets.stop();
        void client
            .destroy()
            .finally(() => leadership.release())
            .finally(() => process.exit(0));
    };
    process.once("SIGTERM", () => {
        shutdown("SIGTERM");
    });
    process.once("SIGINT", () => {
        shutdown("SIGINT");
    });
    process.on("unhandledRejection", (reason: unknown) => {
        logger.error({ err: reason }, "unhandled promise rejection");
    });

    await client.login(configuration.discordToken);
}

main().catch((error: unknown) => {
    if (error instanceof ConfigurationError) {
        process.stderr.write(`${error.message}\n`);
    } else {
        process.stderr.write(`Fatal startup error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    }
    process.exit(1);
});
