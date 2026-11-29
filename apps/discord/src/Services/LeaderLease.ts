import { randomUUID } from "node:crypto";
import type { Logger } from "pino";

export interface LeaseClient {
    acquireLease(name: string, holder: string, ttlSeconds: number): Promise<boolean>;
    releaseLease(name: string, holder: string): Promise<void>;
}

export interface LeaderLeaseOptions {
    readonly name: string;
    readonly holder: string;
    readonly ttlSeconds: number;
    readonly retryMs?: number;
}

const defaultRetryMs = 5_000;

export function leaseHolderFrom(hostname: string | undefined): string {
    const sanitized = (hostname ?? "").replace(/[^A-Za-z0-9._-]/gu, "-").slice(0, 92);
    return sanitized.length > 0 ? `${sanitized}-${randomUUID().slice(0, 8)}` : randomUUID();
}

export class LeaderLease {
    private renewTimer: NodeJS.Timeout | undefined;
    private lastRenewedAt = 0;
    private leading = false;
    private renewing = false;

    public constructor(
        private readonly client: LeaseClient,
        private readonly options: LeaderLeaseOptions,
        private readonly logger: Logger,
        private readonly onLost: (reason: string) => void
    ) {}

    public get isLeader(): boolean {
        return this.leading;
    }

    public async acquire(): Promise<void> {
        const { name, holder, ttlSeconds } = this.options;
        let announcedStandby = false;
        for (;;) {
            try {
                if (await this.client.acquireLease(name, holder, ttlSeconds)) {
                    this.leading = true;
                    this.lastRenewedAt = Date.now();
                    this.logger.info({ lease: name, holder }, "acquired leadership");
                    this.startRenewal();
                    return;
                }
                if (!announcedStandby) {
                    this.logger.info({ lease: name, holder }, "another instance is leading, standing by");
                    announcedStandby = true;
                }
            } catch (error: unknown) {
                this.logger.warn({ err: error, lease: name }, "failed to contact the lease service");
            }
            await new Promise((resolve) => setTimeout(resolve, this.options.retryMs ?? defaultRetryMs));
        }
    }

    public async release(): Promise<void> {
        this.stopRenewal();
        if (!this.leading) {
            return;
        }
        this.leading = false;
        try {
            await this.client.releaseLease(this.options.name, this.options.holder);
        } catch (error: unknown) {
            this.logger.warn({ err: error, lease: this.options.name }, "failed to release leadership");
        }
    }

    private startRenewal(): void {
        const intervalMs = Math.max(1_000, Math.floor((this.options.ttlSeconds * 1000) / 3));
        this.renewTimer = setInterval(() => void this.renew(), intervalMs);
    }

    private stopRenewal(): void {
        if (this.renewTimer !== undefined) {
            clearInterval(this.renewTimer);
            this.renewTimer = undefined;
        }
    }

    private async renew(): Promise<void> {
        if (this.renewing || !this.leading) {
            return;
        }
        this.renewing = true;
        const { name, holder, ttlSeconds } = this.options;
        try {
            if (await this.client.acquireLease(name, holder, ttlSeconds)) {
                this.lastRenewedAt = Date.now();
                return;
            }
            this.lose("another instance holds the lease");
        } catch (error: unknown) {
            this.logger.warn({ err: error, lease: name }, "failed to renew leadership");
            if (Date.now() - this.lastRenewedAt >= ttlSeconds * 1000) {
                this.lose("leadership could not be renewed before the lease expired");
            }
        } finally {
            this.renewing = false;
        }
    }

    private lose(reason: string): void {
        this.stopRenewal();
        this.leading = false;
        this.logger.error({ lease: this.options.name, reason }, "lost leadership");
        this.onLost(reason);
    }
}
