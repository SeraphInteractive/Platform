import type { FastifyBaseLogger } from "fastify";
import type { KeyValueStore } from "../Infrastructure/Cache/KeyValueStore.js";
import type { TokenService } from "../Modules/Auth/TokenService.js";
import type { FeedbackService } from "../Modules/CrewFeedback/FeedbackService.js";
import type { ShotsService } from "../Modules/Shots/ShotsService.js";
import type { LeaderboardService } from "../Modules/Leaderboards/LeaderboardService.js";
import type { RoundsService } from "../Modules/Rounds/RoundsService.js";
import type { ClaService } from "../Modules/Cla/ClaService.js";
import type { AccountDeletionService } from "../Modules/Users/AccountDeletionService.js";
import type { ExternalServices } from "../Modules/External/ExternalServices.js";

interface ScheduledJob {
    readonly name: string;
    readonly intervalMs: number;
    readonly run: () => Promise<void>;
}

export class MaintenanceScheduler {
    private readonly timers: NodeJS.Timeout[] = [];
    private readonly jobs: readonly ScheduledJob[];

    public constructor(
        shotsService: ShotsService,
        tokenService: TokenService,
        leaderboardService: LeaderboardService,
        claService: ClaService,
        feedbackService: FeedbackService,
        private readonly store: KeyValueStore,
        private readonly logger: FastifyBaseLogger,
        externalServices?: ExternalServices,
        roundsService?: RoundsService,
        accountDeletionService?: AccountDeletionService
    ) {
        this.jobs = [
            {
                name: "reclaim-expired-shots",
                intervalMs: 15 * 60 * 1000,
                run: async (): Promise<void> => {
                    const result = await shotsService.reclaimExpired();
                    if (result.reclaimedCount > 0) {
                        this.logger.info({ reclaimed: result.shotCodes }, "reclaimed expired shot claims");
                    }
                }
            },
            {
                name: "purge-expired-tokens",
                intervalMs: 60 * 60 * 1000,
                run: async (): Promise<void> => {
                    await tokenService.purgeExpired();
                }
            },
            {
                name: "crew-feedback-check-ins",
                intervalMs: 5 * 60 * 1000,
                run: async (): Promise<void> => {
                    const closed = await feedbackService.closeExpired();
                    const opened = await feedbackService.openDue();
                    if (closed > 0 || opened > 0) {
                        this.logger.info({ closed, opened }, "updated crew feedback check-ins");
                    }
                }
            },
            {
                name: "finalize-expired-rounds",
                intervalMs: 60 * 1000,
                run: async (): Promise<void> => {
                    if (roundsService !== undefined) {
                        const opened = await roundsService.openDue();
                        if (opened.openedCount > 0) {
                            this.logger.info({ opened: opened.roundIds }, "auto-opened scheduled rounds");
                        }
                        const closed = await roundsService.closeExpiredSubmissions();
                        if (closed.closedCount > 0) {
                            this.logger.info({ closed: closed.roundIds }, "auto-moved expired open rounds to under review");
                        }
                    }
                    const result = await leaderboardService.finalizeExpired();
                    if (result.finalizedCount > 0) {
                        this.logger.info({ finalized: result.roundIds }, "auto-finalized expired voting rounds");
                    }
                }
            },
            {
                name: "expire-guardian-consents",
                intervalMs: 15 * 60 * 1000,
                run: async (): Promise<void> => {
                    const expired = await claService.expirePending();
                    if (expired > 0) {
                        this.logger.info({ expired }, "expired pending guardian consent requests");
                    }
                }
            },
            {
                name: "purge-agreement-pii",
                intervalMs: 6 * 60 * 60 * 1000,
                run: async (): Promise<void> => {
                    const purged = await claService.purgeExpiredPii();
                    if (purged > 0) {
                        this.logger.info({ purged }, "purged personal data from closed agreements");
                    }
                }
            },
            {
                name: "external-api-maintenance",
                intervalMs: 30 * 1000,
                run: async (): Promise<void> => {
                    await externalServices?.runMaintenance();
                }
            },
            {
                name: "sweep-deleted-storage",
                intervalMs: 30 * 60 * 1000,
                run: async (): Promise<void> => {
                    const swept = await shotsService.sweepDeletedStorageObjects();
                    if (swept > 0) {
                        this.logger.info({ swept }, "swept scheduled storage deletions");
                    }
                }
            },
            {
                name: "purge-due-account-deletions",
                intervalMs: 60 * 60 * 1000,
                run: async (): Promise<void> => {
                    if (accountDeletionService === undefined) {
                        return;
                    }
                    const result = await accountDeletionService.purgeDueDeletions();
                    if (result.purgedCount > 0) {
                        this.logger.info({ purged: result.purgedCount }, "purged expired scheduled account deletions");
                    }
                }
            }
        ];
    }

    public start(): void {
        for (const job of this.jobs) {
            const initial = setTimeout(() => void this.execute(job), 10_000);
            const recurring = setInterval(() => void this.execute(job), job.intervalMs);
            initial.unref();
            recurring.unref();
            this.timers.push(initial, recurring);
        }
    }

    public stop(): void {
        for (const timer of this.timers) {
            clearTimeout(timer);
        }
        this.timers.length = 0;
    }

    private async execute(job: ScheduledJob): Promise<void> {
        try {
            const lockSeconds = Math.max(1, Math.floor(job.intervalMs / 1000) - 5);
            if (!(await this.store.setIfAbsent(`job-lock:${job.name}`, String(process.pid), lockSeconds))) {
                return;
            }
            await job.run();
        } catch (error: unknown) {
            this.logger.error({ err: error, job: job.name }, "maintenance job failed");
        }
    }
}
