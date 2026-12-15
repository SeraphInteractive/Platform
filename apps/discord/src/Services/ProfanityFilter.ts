import {
    ButtonBuilder,
    ButtonStyle,
    type Client,
    type Message,
    type PartialMessage,
    PermissionFlagsBits,
    type SendableChannels
} from "discord.js";
import type { Logger } from "pino";
import type { PlatformApiClient } from "../Api/PlatformApiClient.js";
import { Accent, card, plain } from "../Discord/Ui.js";
import { ChannelPurpose, type SettingsStore } from "../State/SettingsStore.js";
import { type InfractionPenalty, type WarningStore } from "../State/WarningStore.js";
import { isExecutive, isLeadership, studioRoles } from "./StudioRoles.js";

const defaultWebAppUrl = "https://dev-app.projectstairway.net";

// word boundaries and exact root patterns for banned profanity & slurs
const profanityPatterns: readonly RegExp[] = Object.freeze([
    // f-word variants
    /\bf+[u_*\-.\s04]+c+k+(?:e+r+|i+n+g+|s+|e+d+|a+|y+)?\b/iu,
    /\bm+o+t+h+e+r+f+[u_*\-.\s04]+c+k+(?:e+r+|i+n+g+|s+|e+d+)?\b/iu,
    /\bf+u+q+\b/iu,
    /\bf+k+n+\b/iu,
    // s-word variants (require s+h to prevent false positives on 'let's hit' or 'it's hit')
    /\bs+h+[i1!|*_.\-\s0]+t+(?:t+e+r+|t+y+|s+|e+d+|i+n+g+|h+e+a+d+)?\b/iu,
    /\bb+u+l+l+s+h+[i1!|*_.\-\s0]+t+\b/iu,
    /\bd+i+p+s+h+[i1!|*_.\-\s0]+t+\b/iu,
    // b-word variants
    /\bb+[i1!|*_.\-\s]+t+c+h+(?:e+s+|i+n+g+|y+)?\b/iu,
    /\bb+a+s+t+a+r+d+(?:s+)?\b/iu,
    // a-word variants (ensuring word boundaries to avoid assassin/pass/classic)
    /\ba+s+s+h+o+l+e+(?:s+)?\b/iu,
    /\bd+u+m+b+a+s+s+(?:es+)?\b/iu,
    /\bj+a+c+k+a+s+s+(?:es+)?\b/iu,
    /\b(a+s+s+e+s|a+s+s+w+i+p+e|a+s+s+h+a+t)\b/iu,
    // explicit slurs and severe derogatory terms
    /\bn+[i1!|]+g+g+([e3a4]|e+r+)(?:s+)?\b/iu,
    /\bn+[i1!|]+g+a+(?:s+)?\b/iu,
    /\bf+[a4]+g+[o0]+t+(?:s+)?\b/iu,
    /\bf+[a4]+g+(?:s+)?\b/iu,
    /\bc+[u_*\-.\s04]+n+t+(?:s+)?\b/iu,
    /\br+e+t+a+r+d+(?:e+d+|s+)?\b/iu,
    /\bt+r+a+n+n+y+\b/iu,
    /\bk+y+s+\b/iu,
    /\bk+i+l+l+\s+y+o+u+r+s+e+l+f+\b/iu,
    // c-word / d-word / p-word explicit sexual insults
    /\bd+[i1!|]+c+k+h+e+a+d+(?:s+)?\b/iu,
    /\bp+[u_*\-.\s]+s+s+y+(?:i+e+s+)?\b/iu,
    /\bw+h+[o0]+r+e+(?:s+)?\b/iu,
    /\bs+l+[u_*\-.\s04]+t+(?:s+)?\b/iu,
    // nsfw brainrot
    /\bg+y+a+t+t*(?:s+)?\b/iu,
    /\bg+[o0]+[o0]+n+(?:e+r+|i+n+g+|s+)?\b/iu,
    // avoid blocking "edge" alone to preserve 3d modeling context
    /\be+d+g+(?:i+n+g+|e+r+)\b/iu,
    /\bd+[i1!|]+d+d+y+\s+p+a+r+t+y+\b/iu,
    /\bo+[i1!|]+l+\s+u+p+\b/iu,
    /\bf+r+e+a+k+y+\s+b+o+b+\b/iu,
    /\bt+h+u+g+\s+s+h+a+k+e+r+\b/iu
]);

export function normalizeContent(raw: string): string {
    let normalized = raw
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/gu, "") // strip combining accents
        .replace(/[\u200B-\u200D\uFEFF]/gu, "") // strip zero-width chars
        .replace(/[@4]/gu, "a")
        .replace(/[3€]/gu, "e")
        .replace(/[1!|]/gu, "i")
        .replace(/[0]/gu, "o")
        .replace(/[$5]/gu, "s")
        .replace(/[7+]/gu, "t")
        .replace(/[8]/gu, "b");

    // collapse single-letter spaced or punctuated obfuscations: "f u c k you" -> "fuck you", "f.u.c.k" -> "fuck"
    for (let i = 0; i < 5; i++) {
        const next = normalized.replace(/\b([a-z0-9])[\s_.*-]+(?=[a-z0-9]\b)/gi, "$1");
        if (next === normalized) {
            break;
        }
        normalized = next;
    }

    return normalized;
}

export function compileAutoModRule(pattern: string, isRegex: boolean): RegExp | null {
    try {
        const trimmed = pattern.trim();
        if (trimmed.length === 0 || trimmed.length > 250) {
            return null;
        }
        if (isRegex) {
            // reject nested quantifiers that cause catastrophic exponential backtracking
            if (/(?:[+*]|\{\d+,?\d*\})\s*(?:[+*]|\{\d+,?\d*\})|\([^)]{1,50}[+*][^)]{0,50}\)[+*]/u.test(trimmed)) {
                return null;
            }
            return new RegExp(trimmed, "iu");
        }
        const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
        if (!escaped) {
            return null;
        }
        const segmented = escaped
            .split("")
            .map((char) => `${char}+`)
            .join("[_.*\\-\\s]*");
        return new RegExp(`\\b${segmented}\\b`, "iu");
    } catch {
        return null;
    }
}

export function detectProfanity(content: string, customPatterns: readonly RegExp[] = []): { matched: boolean; terms: string[] } {
    if (!content || content.trim().length === 0) {
        return { matched: false, terms: [] };
    }

    const matchedTerms = new Set<string>();
    const normalized = normalizeContent(content);
    const allPatterns = customPatterns.length > 0 ? [...profanityPatterns, ...customPatterns] : profanityPatterns;

    // check direct patterns on raw content and normalized content
    for (const pattern of allPatterns) {
        const rawMatch = content.match(pattern);
        if (rawMatch !== null) {
            matchedTerms.add(rawMatch[0].toLowerCase());
        }
        const normMatch = normalized.match(pattern);
        if (normMatch !== null) {
            matchedTerms.add(normMatch[0].toLowerCase());
        }
    }

    return {
        matched: matchedTerms.size > 0,
        terms: Array.from(matchedTerms)
    };
}

export class ProfanityFilter {
    private customPatterns: readonly RegExp[] = [];
    private syncTimer: NodeJS.Timeout | undefined;

    public constructor(
        private readonly client: Client,
        private readonly guildId: string,
        private readonly settings: SettingsStore,
        private readonly warningStore: WarningStore,
        private readonly logger: Logger,
        private readonly api?: PlatformApiClient,
        private readonly webAppUrl?: string
    ) {}

    private rulesUrl(): string {
        return `${(this.webAppUrl ?? defaultWebAppUrl).replace(/\/+$/u, "")}/rules`;
    }

    public start(): void {
        if (this.api !== undefined) {
            void this.syncRules();
            this.syncTimer = setInterval(() => {
                void this.syncRules();
            }, 60_000);
        }
    }

    public stop(): void {
        if (this.syncTimer !== undefined) {
            clearInterval(this.syncTimer);
            this.syncTimer = undefined;
        }
    }

    public async syncRules(): Promise<void> {
        if (this.api === undefined) {
            return;
        }
        try {
            const rules = await this.api.listAutoModRules();
            const compiled: RegExp[] = [];
            for (const rule of rules) {
                const reg = compileAutoModRule(rule.pattern, rule.isRegex);
                if (reg !== null) {
                    compiled.push(reg);
                } else {
                    this.logger.warn({ pattern: rule.pattern, isRegex: rule.isRegex }, "invalid automod rule skipped");
                }
            }
            this.customPatterns = compiled;
        } catch (error: unknown) {
            this.logger.warn({ err: error }, "failed to sync automod rules from platform api");
        }
    }

    public async inspectMessage(messageInstance: Message | PartialMessage): Promise<void> {
        if (
            messageInstance.author === null ||
            messageInstance.author?.bot ||
            messageInstance.guildId !== this.guildId ||
            !messageInstance.content
        ) {
            return;
        }

        // bypass check for staff / leadership roles
        const member = messageInstance.member ?? (await messageInstance.guild?.members.fetch(messageInstance.author.id).catch(() => null));
        const isStaff =
            member !== null &&
            member !== undefined &&
            (member.permissions.has(PermissionFlagsBits.Administrator) ||
                member.roles.cache.some((role) => {
                    const studio = studioRoles.find((r) => r.name === role.name);
                    return studio !== undefined && isLeadership(studio.tier);
                }));

        if (isStaff) {
            return;
        }

        const check = detectProfanity(messageInstance.content, this.customPatterns);
        if (!check.matched) {
            return;
        }

        const author = messageInstance.author;
        const channel = messageInstance.channel;
        const snippet = plain(messageInstance.content, 250);

        // delete offending message immediately
        await messageInstance.delete().catch((err) => {
            this.logger.warn({ err, messageId: messageInstance.id }, "failed to delete profanity message");
        });

        // record warning and compute progressive penalty tier
        const penalty: InfractionPenalty = this.warningStore.addWarning(
            author.id,
            `Profanity detected: ${check.terms.join(", ")}`,
            channel.id,
            snippet
        );

        this.logger.info(
            {
                userId: author.id,
                channelId: channel.id,
                penaltyType: penalty.type,
                terms: check.terms,
                isStaff
            },
            "profanity detected by automod"
        );

        const rulesLink = this.rulesUrl();
        switch (penalty.type) {
            case "warning": {
                const stageLabel = penalty.offenceLevel === 0 ? "1st offence stage" : "2nd offence stage";
                await author
                    .send(
                        card(
                            Accent.Amber,
                            [
                                `## Warning: Prohibited Language (${penalty.current}/${penalty.max})`,
                                `Your message in <#${channel.id}> was removed by AutoMod for prohibited language.`,
                                `**Removed content:**\n> ${snippet}`,
                                `*Current progress:* **${penalty.current}/${penalty.max} warnings** (${stageLabel}).\n` +
                                    `Please keep discussions respectful and PG-13 in accordance with our [Discord Rules](${rulesLink}).`
                            ],
                            { link: { label: "Discord Rules", url: rulesLink } }
                        )
                    )
                    .catch(() => undefined);

                await this.logToModChannel(
                    Accent.Amber,
                    `## AutoMod Warning (${penalty.current}/${penalty.max})`,
                    `**User:** <@${author.id}> (${plain(author.tag ?? author.username)})\n` +
                        `**Channel:** <#${channel.id}>\n` +
                        `**Warning count:** **${penalty.current}/${penalty.max}** (${stageLabel})\n` +
                        `**Staff member:** ${isStaff ? "Yes" : "No"}\n` +
                        `**Matched terms:** \`${check.terms.join("`, `")}\`\n` +
                        `**Message snippet:**\n> ${snippet}`
                );
                return;
            }

            case "first_offence_24h": {
                if (isStaff) {
                    await author
                        .send(
                            card(
                                Accent.Amber,
                                [
                                    "## 1st Offence Reached: 5 Warnings",
                                    "You have reached **5 warnings** for prohibited language in Project Stairway.",
                                    `**Violation snippet:**\n> ${snippet}`,
                                    `Staff notice: Timeouts are bypassed for staff roles. Next penalty threshold is 3 additional warnings (2nd offence).\n` +
                                        `Please review our [Discord Rules](${rulesLink}).`
                                ],
                                { link: { label: "Discord Rules", url: rulesLink } }
                            )
                        )
                        .catch(() => undefined);

                    await this.logToModChannel(
                        Accent.Amber,
                        "## 1st Offence: Staff Warning Reached (Timeout Bypassed)",
                        `**User:** <@${author.id}> (${plain(author.tag ?? author.username)})\n` +
                            `**Channel:** <#${channel.id}>\n` +
                            `**Status:** Reached 5 warnings (Staff role: 24h timeout bypassed)\n` +
                            `**Next stage:** 3 warnings to 2nd offence stage\n` +
                            `**Matched terms:** \`${check.terms.join("`, `")}\`\n` +
                            `**Message snippet:**\n> ${snippet}`
                    );
                    return;
                }

                if (member !== null && member !== undefined) {
                    await member.timeout(penalty.durationMs, "1st offence: 5 profanity warnings reached (24h timeout)").catch((err) => {
                        this.logger.error({ err, userId: author.id }, "failed to apply 24h timeout");
                    });
                }

                await author
                    .send(
                        card(
                            Accent.Crimson,
                            [
                                "## 1st Offence: 24-Hour Timeout",
                                "You have reached **5 warnings** for prohibited language in Project Stairway.",
                                `**Violation snippet:**\n> ${snippet}`,
                                `*Next penalty:* 3 more warnings will trigger a **1-week timeout (2nd offence)**.\n` +
                                    `Please review our [Discord Rules](${rulesLink}) before returning to chat.`
                            ],
                            { link: { label: "Discord Rules", url: rulesLink } }
                        )
                    )
                    .catch(() => undefined);

                await this.logToModChannel(
                    Accent.Crimson,
                    "## 1st Offence: 24-Hour Timeout Applied",
                    `**User:** <@${author.id}> (${plain(author.tag ?? author.username)})\n` +
                        `**Channel:** <#${channel.id}>\n` +
                        `**Status:** Reached 5 warnings (24h timeout executed)\n` +
                        `**Next stage:** 3 warnings to 1-week timeout (2nd offence)\n` +
                        `**Matched terms:** \`${check.terms.join("`, `")}\`\n` +
                        `**Message snippet:**\n> ${snippet}`
                );
                return;
            }

            case "second_offence_1w": {
                if (isStaff) {
                    await author
                        .send(
                            card(
                                Accent.Crimson,
                                [
                                    "## 2nd Offence Reached: 3 Additional Warnings",
                                    "You have reached **3 additional warnings** after your previous offence threshold.",
                                    `**Violation snippet:**\n> ${snippet}`,
                                    "Staff notice: 1-week timeout was bypassed for staff roles.\n" +
                                        "Final warning: Exceeding this stage will alert Executive Leadership for administrative review."
                                ],
                                { link: { label: "Discord Rules", url: rulesLink } }
                            )
                        )
                        .catch(() => undefined);

                    await this.logToModChannel(
                        Accent.Crimson,
                        "## 2nd Offence: Staff Warning Reached (Timeout Bypassed)",
                        `**User:** <@${author.id}> (${plain(author.tag ?? author.username)})\n` +
                            `**Channel:** <#${channel.id}>\n` +
                            `**Status:** Reached 2nd offence stage (Staff role: 1-week timeout bypassed)\n` +
                            `**Next stage:** 1 warning triggers Executive Leadership escalation alert\n` +
                            `**Matched terms:** \`${check.terms.join("`, `")}\`\n` +
                            `**Message snippet:**\n> ${snippet}`
                    );
                    return;
                }

                if (member !== null && member !== undefined) {
                    await member.timeout(penalty.durationMs, "2nd offence: 3 additional warnings reached (1-week timeout)").catch((err) => {
                        this.logger.error({ err, userId: author.id }, "failed to apply 1-week timeout");
                    });
                }

                await author
                    .send(
                        card(
                            Accent.Crimson,
                            [
                                "## 2nd Offence: 1-Week Timeout",
                                "You have reached **3 additional warnings** after your previous timeout.",
                                `**Violation snippet:**\n> ${snippet}`,
                                `**Final Warning:** 1 more violation will result in a **1-month server ban**.\n` +
                                    `Please review our [Discord Rules](${rulesLink}).`
                            ],
                            { link: { label: "Discord Rules", url: rulesLink } }
                        )
                    )
                    .catch(() => undefined);

                await this.logToModChannel(
                    Accent.Crimson,
                    "## 2nd Offence: 1-Week Timeout Applied",
                    `**User:** <@${author.id}> (${plain(author.tag ?? author.username)})\n` +
                        `**Channel:** <#${channel.id}>\n` +
                        `**Status:** Reached 2nd offence (1-week timeout executed)\n` +
                        `**Next stage:** 1 warning to 1-month server ban (3rd offence)\n` +
                        `**Matched terms:** \`${check.terms.join("`, `")}\`\n` +
                        `**Message snippet:**\n> ${snippet}`
                );
                return;
            }

            case "third_offence_ban": {
                const guild =
                    this.client.guilds.cache.get(this.guildId) ?? (await this.client.guilds.fetch(this.guildId).catch(() => null));

                if (isStaff) {
                    // find executive roles to ping
                    const executiveRoles = guild?.roles.cache.filter((role) => {
                        const studio = studioRoles.find((r) => r.name === role.name);
                        return studio !== undefined && isExecutive(studio.tier);
                    });
                    const execPings =
                        executiveRoles && executiveRoles.size > 0 ? executiveRoles.map((r) => `<@&${r.id}>`).join(" ") : "@here";

                    await author
                        .send(
                            card(Accent.Crimson, [
                                "## Staff Escalation: Stage 2 Offences Exceeded",
                                "You have exceeded Stage 2 offences for prohibited language in Project Stairway.",
                                `**Violation snippet:**\n> ${snippet}`,
                                "Staff notice: Automatic server bans are bypassed for staff roles. Executive Leadership has been notified for administrative review."
                            ])
                        )
                        .catch(() => undefined);

                    await this.logToModChannel(
                        Accent.Crimson,
                        "## Staff Escalation: Supervisor Exceeded Stage 2 Offences",
                        `${execPings}\n` +
                            `**User:** <@${author.id}> (${plain(author.tag ?? author.username)})\n` +
                            `**Channel:** <#${channel.id}>\n` +
                            `**Status:** Exceeded Stage 2 offences (Automatic ban bypassed for staff)\n` +
                            `**Notice:** Executive leadership review required.\n` +
                            `**Matched terms:** \`${check.terms.join("`, `")}\`\n` +
                            `**Message snippet:**\n> ${snippet}`
                    );
                    return;
                }

                const apologyButton = new ButtonBuilder()
                    .setCustomId("apology_request")
                    .setLabel("Request Ban Apology Review")
                    .setStyle(ButtonStyle.Primary);

                // send DM with apology review request button before banning
                await author
                    .send(
                        card(
                            Accent.Crimson,
                            [
                                "## 3rd Offence: Server Ban",
                                "You have accumulated repeated profanity violations after multiple timeouts.",
                                `**Violation snippet:**\n> ${snippet}`,
                                "Only banned members who submit a sincere apology may be reviewed by leadership for unbanning.\n" +
                                    "Use `/ban-apology` or click the button below to submit your apology for supervisor review:"
                            ],
                            {
                                actions: [apologyButton],
                                link: { label: "Discord Rules", url: rulesLink }
                            }
                        )
                    )
                    .catch(() => undefined);

                if (guild !== null) {
                    await guild.members
                        .ban(author.id, {
                            reason: "3rd offence: Repeated profanity infractions (1-month ban policy)"
                        })
                        .catch((err) => {
                            this.logger.error({ err, userId: author.id }, "failed to ban member on 3rd offence");
                        });
                }

                await this.logToModChannel(
                    Accent.Crimson,
                    "## 3rd Offence: User Banned from Server",
                    `**User:** <@${author.id}> (${plain(author.tag ?? author.username)})\n` +
                        `**Channel:** <#${channel.id}>\n` +
                        `**Status:** Reached 3rd offence (Server ban executed)\n` +
                        `**Apology status:** Eligible to submit a Ban Apology Review\n` +
                        `**Matched terms:** \`${check.terms.join("`, `")}\`\n` +
                        `**Message snippet:**\n> ${snippet}`
                );
                return;
            }
        }
    }

    private async logToModChannel(accent: Accent, title: string, body: string): Promise<void> {
        const modChannelId = this.settings.channel(ChannelPurpose.ModerationLogs);
        if (modChannelId === undefined) {
            return;
        }
        const ch = await this.client.channels.fetch(modChannelId).catch(() => null);
        if (ch !== null && ch.isSendable() && !ch.isDMBased()) {
            await (ch as SendableChannels)
                .send(card(accent, [title, body], { link: { label: "Discord Rules", url: this.rulesUrl() } }))
                .catch((err) => {
                    this.logger.warn({ err }, "failed to post to moderation-logs channel");
                });
        }
    }
}
