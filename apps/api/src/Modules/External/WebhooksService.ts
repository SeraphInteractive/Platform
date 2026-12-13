import { createHmac, randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import type { LookupAddress } from "node:dns";
import { and, count, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { ConflictError, NotFoundError } from "../../Common/Errors/ApplicationError.js";
import { generateSecret } from "../../Common/Security/Secrets.js";
import { PiiCipher } from "../../Common/Security/PiiCipher.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    integrationClients,
    webhookDeliveries,
    webhookSubscriptions,
    type IntegrationClientRecord,
    type WebhookDeliveryRecord,
    type WebhookSubscriptionRecord
} from "../../Infrastructure/Database/Schema.js";
import type { ShotChangeEvent } from "./ExternalEventTap.js";
import type { ExternalPresenter } from "./ExternalPresenter.js";
import { assertSafeWebhookUrl, isBlockedAddress, systemResolver, type HostResolver } from "./WebhookSecurity.js";

export const webhookEventTypes = [
    "task.status_changed",
    "task.assigned",
    "comment.created",
    "preview.attached",
    "task.updated",
    "entity.updated"
] as const;
export type WebhookEventType = (typeof webhookEventTypes)[number];

export interface WebhookRequest {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
}

export interface WebhookTransport {
    resolve: HostResolver;
    send(request: WebhookRequest): Promise<{ readonly status: number }>;
}

const sendTimeoutMs = 10_000;
const maxSubscriptionsPerClient = 10;
const maxAttempts = 8;
const disableAfterConsecutiveFailures = 25;
const leaseMs = 5 * 60 * 1000;
/** Delay before attempt n+1 after attempt n failed. */
const backoffSeconds = [30, 120, 600, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600] as const;
const deliveryRetentionMs = 14 * 24 * 60 * 60 * 1000;

/** HTTPS delivery that validates every address at connect time, so DNS rebinding cannot reach internal hosts. */
export const defaultWebhookTransport: WebhookTransport = {
    resolve: systemResolver,
    send: (request) =>
        new Promise((resolve, reject) => {
            const pinnedLookup = (
                hostname: string,
                options: { all?: boolean },
                callback: (error: Error | null, address?: string | LookupAddress[], family?: number) => void
            ): void => {
                dnsLookup(hostname, { all: true }).then(
                    (addresses) => {
                        if (addresses.length === 0 || addresses.some((entry) => isBlockedAddress(entry.address))) {
                            callback(new Error("The webhook host resolves to a non-public address."));
                            return;
                        }
                        const first = addresses[0];
                        if (options.all === true || first === undefined) {
                            callback(null, addresses);
                        } else {
                            callback(null, first.address, first.family);
                        }
                    },
                    (error: unknown) => {
                        callback(error instanceof Error ? error : new Error("lookup failed"));
                    }
                );
            };
            const outgoing = httpsRequest(
                request.url,
                { method: "POST", headers: request.headers, timeout: sendTimeoutMs, lookup: pinnedLookup as never },
                (response) => {
                    response.resume();
                    resolve({ status: response.statusCode ?? 0 });
                }
            );
            outgoing.on("timeout", () => {
                outgoing.destroy(new Error("The webhook endpoint timed out."));
            });
            outgoing.on("error", reject);
            outgoing.end(request.body);
        })
};

export function signWebhook(secret: string, timestamp: number, body: string): string {
    return `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex")}`;
}

function clientSeesShot(client: IntegrationClientRecord, shot: { projectId: string | null; departmentId: string | null }): boolean {
    const projectOk = client.projectIds.length === 0 || (shot.projectId !== null && client.projectIds.includes(shot.projectId));
    const departmentOk =
        client.departmentIds.length === 0 || shot.departmentId === null || client.departmentIds.includes(shot.departmentId);
    return projectOk && departmentOk;
}

export interface WebhookSubscriptionView {
    readonly id: string;
    readonly url: string;
    readonly events: WebhookEventType[];
    readonly isActive: boolean;
    readonly consecutiveFailures: number;
    readonly disabledAt: string | null;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly secret?: string;
}

function viewOf(row: WebhookSubscriptionRecord, secret?: string): WebhookSubscriptionView {
    return {
        id: row.id,
        url: row.url,
        events: row.events.filter((event): event is WebhookEventType => (webhookEventTypes as readonly string[]).includes(event)),
        isActive: row.isActive,
        consecutiveFailures: row.consecutiveFailures,
        disabledAt: row.disabledAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        ...(secret === undefined ? {} : { secret })
    };
}

export class WebhooksService {
    private transport: WebhookTransport = defaultWebhookTransport;
    private readonly cipher: PiiCipher;

    public constructor(
        private readonly database: Database,
        private readonly presenter: ExternalPresenter,
        piiEncryptionKey: string | undefined,
        appKey: string
    ) {
        this.cipher = new PiiCipher(piiEncryptionKey, appKey);
    }

    /** Replaces DNS and HTTP delivery (tests, or a proxy-based egress). */
    public useTransport(transport: WebhookTransport): void {
        this.transport = transport;
    }

    public async create(
        client: IntegrationClientRecord,
        input: { url: string; events: readonly WebhookEventType[] }
    ): Promise<WebhookSubscriptionView> {
        await assertSafeWebhookUrl(input.url, this.transport.resolve);
        const [existing] = await this.database
            .select({ total: count() })
            .from(webhookSubscriptions)
            .where(eq(webhookSubscriptions.clientId, client.id));
        if ((existing?.total ?? 0) >= maxSubscriptionsPerClient) {
            throw new ConflictError(`At most ${maxSubscriptionsPerClient} webhook subscriptions are allowed per integration.`);
        }
        const id = randomUUID();
        const secret = generateSecret("whsec_", 32);
        const [row] = await this.database
            .insert(webhookSubscriptions)
            .values({
                id,
                clientId: client.id,
                url: input.url,
                secretEncrypted: this.cipher.encrypt(secret, `webhook:${id}`),
                events: [...new Set(input.events)]
            })
            .returning();
        if (row === undefined) {
            throw new Error("Webhook insert returned no row.");
        }
        return viewOf(row, secret);
    }

    public async list(client: IntegrationClientRecord): Promise<WebhookSubscriptionView[]> {
        const rows = await this.database
            .select()
            .from(webhookSubscriptions)
            .where(eq(webhookSubscriptions.clientId, client.id))
            .orderBy(webhookSubscriptions.createdAt, webhookSubscriptions.id);
        return rows.map((row) => viewOf(row));
    }

    public async get(client: IntegrationClientRecord, id: string): Promise<WebhookSubscriptionView> {
        return viewOf(await this.owned(client, id));
    }

    public async update(
        client: IntegrationClientRecord,
        id: string,
        input: { url?: string; events?: readonly WebhookEventType[]; isActive?: boolean }
    ): Promise<WebhookSubscriptionView> {
        await this.owned(client, id);
        if (input.url !== undefined) {
            await assertSafeWebhookUrl(input.url, this.transport.resolve);
        }
        const [row] = await this.database
            .update(webhookSubscriptions)
            .set({
                ...(input.url === undefined ? {} : { url: input.url }),
                ...(input.events === undefined ? {} : { events: [...new Set(input.events)] }),
                ...(input.isActive === undefined
                    ? {}
                    : input.isActive
                      ? { isActive: true, disabledAt: null, consecutiveFailures: 0 }
                      : { isActive: false, disabledAt: new Date() })
            })
            .where(eq(webhookSubscriptions.id, id))
            .returning();
        if (row === undefined) {
            throw new NotFoundError("Webhook");
        }
        return viewOf(row);
    }

    public async delete(client: IntegrationClientRecord, id: string): Promise<void> {
        await this.owned(client, id);
        await this.database.delete(webhookSubscriptions).where(eq(webhookSubscriptions.id, id));
    }

    public async deliveries(
        client: IntegrationClientRecord,
        id: string,
        limit: number,
        before: { createdAt: string; id: string } | null
    ): Promise<{ rows: WebhookDeliveryRecord[]; keys: string[] }> {
        await this.owned(client, id);
        const rows = await this.database
            .select({
                row: webhookDeliveries,
                key: sql<string>`to_char(${webhookDeliveries.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
            })
            .from(webhookDeliveries)
            .where(
                and(
                    eq(webhookDeliveries.subscriptionId, id),
                    before === null
                        ? undefined
                        : sql`(${webhookDeliveries.createdAt}, ${webhookDeliveries.id}) < (${before.createdAt}::timestamptz, ${before.id}::uuid)`
                )
            )
            .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
            .limit(limit + 1);
        return { rows: rows.map((entry) => entry.row), keys: rows.map((entry) => entry.key) };
    }

    /** Queues an event for every active subscription whose client may see the shot. */
    public async emit(
        type: WebhookEventType,
        shot: { readonly projectId: string | null; readonly departmentId: string | null },
        data: Record<string, unknown>
    ): Promise<void> {
        const subscribers = await this.database
            .select({ subscription: webhookSubscriptions, client: integrationClients })
            .from(webhookSubscriptions)
            .innerJoin(integrationClients, eq(integrationClients.id, webhookSubscriptions.clientId))
            .where(and(eq(webhookSubscriptions.isActive, true), sql`${type} = ANY(${webhookSubscriptions.events})`));
        const targets = subscribers.filter((entry) => entry.client.revokedAt === null && clientSeesShot(entry.client, shot));
        if (targets.length === 0) {
            return;
        }
        const eventId = randomUUID();
        const payload = { id: eventId, type, createdAt: new Date().toISOString(), data };
        await this.database
            .insert(webhookDeliveries)
            .values(targets.map((entry) => ({ subscriptionId: entry.subscription.id, eventId, eventType: type, payload })));
    }

    /** Entry point for shot lifecycle events captured from the notifier. */
    public async handleShotChange(event: ShotChangeEvent): Promise<void> {
        const task = await this.presenter.summary(event.taskId);
        if (task === null) {
            return;
        }
        const projectId = typeof task.projectId === "string" ? task.projectId : null;
        const departmentId = typeof task.departmentId === "string" ? task.departmentId : null;
        await this.emit(
            event.type,
            { projectId, departmentId },
            {
                task,
                ...(event.type === "task.status_changed" ? { from: event.from, to: event.to } : {})
            }
        );
        if (
            event.type === "task.status_changed" &&
            (event.to === "claimed" || ((event.from === "claimed" || event.from === "retake") && event.to === "available"))
        ) {
            await this.emit(
                "task.assigned",
                { projectId, departmentId },
                {
                    task,
                    previousAssigneeId: null,
                    assigneeId: typeof task.assigneeId === "string" ? task.assigneeId : null
                }
            );
        }
    }

    /** Sends every due delivery once; failures are rescheduled with exponential backoff. Returns the number attempted. */
    public async deliverDue(limit = 50): Promise<number> {
        // compare with the database clock: next_attempt_at defaults to now() in the database
        const due = await this.database
            .select()
            .from(webhookDeliveries)
            .where(and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, sql`now()`)))
            .orderBy(webhookDeliveries.nextAttemptAt)
            .limit(limit);
        let attempted = 0;
        for (let index = 0; index < due.length; index += 10) {
            const results = await Promise.all(due.slice(index, index + 10).map((delivery) => this.attempt(delivery)));
            attempted += results.filter(Boolean).length;
        }
        return attempted;
    }

    public async purge(): Promise<number> {
        const removed = await this.database
            .delete(webhookDeliveries)
            .where(
                and(
                    inArray(webhookDeliveries.status, ["delivered", "failed"]),
                    lt(webhookDeliveries.createdAt, new Date(Date.now() - deliveryRetentionMs))
                )
            )
            .returning({ id: webhookDeliveries.id });
        return removed.length;
    }

    private async attempt(delivery: WebhookDeliveryRecord): Promise<boolean> {
        // Lease the row so a parallel worker does not send the same delivery. The update only matches while the row is
        // still due, and Postgres checks that again on the latest row version, so only one worker gets the lease.
        // Do not compare next_attempt_at for equality: Postgres stores microseconds and a JavaScript Date keeps milliseconds.
        const [leased] = await this.database
            .update(webhookDeliveries)
            .set({ nextAttemptAt: new Date(Date.now() + leaseMs) })
            .where(
                and(
                    eq(webhookDeliveries.id, delivery.id),
                    eq(webhookDeliveries.status, "pending"),
                    lte(webhookDeliveries.nextAttemptAt, sql`now()`)
                )
            )
            .returning({ id: webhookDeliveries.id });
        if (leased === undefined) {
            return false;
        }
        const [subscription] = await this.database
            .select()
            .from(webhookSubscriptions)
            .where(eq(webhookSubscriptions.id, delivery.subscriptionId))
            .limit(1);
        if (subscription === undefined || !subscription.isActive) {
            await this.database
                .update(webhookDeliveries)
                .set({ status: "failed", lastError: "The subscription is disabled." })
                .where(eq(webhookDeliveries.id, delivery.id));
            return false;
        }
        const body = JSON.stringify(delivery.payload);
        const timestamp = Math.floor(Date.now() / 1000);
        const secret = this.cipher.decrypt(subscription.secretEncrypted, `webhook:${subscription.id}`) as string;
        let failure: string | null = null;
        try {
            const result = await this.transport.send({
                url: subscription.url,
                headers: {
                    "Content-Type": "application/json",
                    "User-Agent": "ProjectStairway-Webhooks/1",
                    "X-Stairway-Event": delivery.eventType,
                    "X-Stairway-Delivery": delivery.id,
                    "X-Stairway-Timestamp": String(timestamp),
                    "X-Stairway-Signature": signWebhook(secret, timestamp, body)
                },
                body
            });
            if (result.status < 200 || result.status >= 300) {
                failure = `The endpoint answered HTTP ${result.status}.`;
            }
        } catch (error: unknown) {
            failure = (error instanceof Error ? error.message : "Delivery failed.").slice(0, 200);
        }
        const attempts = delivery.attempts + 1;
        if (failure === null) {
            await this.database
                .update(webhookDeliveries)
                .set({ status: "delivered", attempts, deliveredAt: new Date(), lastError: null })
                .where(eq(webhookDeliveries.id, delivery.id));
            await this.database
                .update(webhookSubscriptions)
                .set({ consecutiveFailures: 0 })
                .where(eq(webhookSubscriptions.id, subscription.id));
            return true;
        }
        const exhausted = attempts >= maxAttempts;
        const delaySeconds = backoffSeconds[Math.min(attempts - 1, backoffSeconds.length - 1)] ?? 43_200;
        await this.database
            .update(webhookDeliveries)
            .set({
                status: exhausted ? "failed" : "pending",
                attempts,
                lastError: failure,
                nextAttemptAt: new Date(Date.now() + delaySeconds * 1000)
            })
            .where(eq(webhookDeliveries.id, delivery.id));
        const failures = subscription.consecutiveFailures + 1;
        await this.database
            .update(webhookSubscriptions)
            .set({
                consecutiveFailures: failures,
                ...(failures >= disableAfterConsecutiveFailures ? { isActive: false, disabledAt: new Date() } : {})
            })
            .where(eq(webhookSubscriptions.id, subscription.id));
        return true;
    }

    private async owned(client: IntegrationClientRecord, id: string): Promise<WebhookSubscriptionRecord> {
        const [row] = await this.database
            .select()
            .from(webhookSubscriptions)
            .where(and(eq(webhookSubscriptions.id, id), eq(webhookSubscriptions.clientId, client.id)))
            .limit(1);
        if (row === undefined) {
            throw new NotFoundError("Webhook");
        }
        return row;
    }
}
