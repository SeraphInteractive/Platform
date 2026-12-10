import { lt } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { ApplicationConfiguration } from "../../Configuration/ApplicationConfiguration.js";
import type { KeyValueStore } from "../../Infrastructure/Cache/KeyValueStore.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import { externalAuditLog, entityTombstones, shotTombstones } from "../../Infrastructure/Database/Schema.js";
import type { Notifier } from "../../Infrastructure/Notifications/Notification.js";
import type { ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import type { ReviewsService } from "../Shots/ReviewsService.js";
import type { ShotsService } from "../Shots/ShotsService.js";
import { CatalogService } from "./CatalogService.js";
import { CommentsService } from "./CommentsService.js";
import type { CursorCodec } from "./Cursor.js";
import { EntitiesService } from "./EntitiesService.js";
import type { ExternalAuditService } from "./ExternalAudit.js";
import type { ExternalEventTap } from "./ExternalEventTap.js";
import { ExternalPresenter } from "./ExternalPresenter.js";
import type { IdempotencyService } from "./IdempotencyService.js";
import { TasksService } from "./TasksService.js";
import { UploadsService } from "./UploadsService.js";
import { WebhooksService } from "./WebhooksService.js";

export interface ExternalServiceDependencies {
    readonly database: Database;
    readonly configuration: ApplicationConfiguration;
    readonly keyValueStore: KeyValueStore;
    readonly notifier: Notifier;
    readonly objectStorage: ObjectStorage;
    readonly shotsService: ShotsService;
    readonly reviewsService: ReviewsService;
    readonly idempotency: IdempotencyService;
    readonly audit: ExternalAuditService;
    readonly cursors: CursorCodec;
    /** Notifier decorator that mirrors shot events into webhooks; optional so tests can build the services alone. */
    readonly eventTap?: ExternalEventTap;
    readonly logger: FastifyBaseLogger;
}

/** Services behind the resource endpoints (catalog, tasks, comments, uploads, previews, webhooks). */
export interface ExternalServices {
    readonly presenter: ExternalPresenter;
    readonly catalog: CatalogService;
    readonly entities: EntitiesService;
    readonly tasks: TasksService;
    readonly comments: CommentsService;
    readonly uploads: UploadsService;
    readonly webhooks: WebhooksService;
    /** Called by the maintenance scheduler: delivers due webhooks, then (at most every ten minutes) housekeeping. */
    runMaintenance(): Promise<void>;
}

const housekeepingIntervalMs = 10 * 60 * 1000;
const tombstoneRetentionMs = 30 * 24 * 60 * 60 * 1000;
const auditRetentionMs = 400 * 24 * 60 * 60 * 1000;

export function createExternalServices(dependencies: ExternalServiceDependencies): ExternalServices {
    const { database, configuration, objectStorage, logger } = dependencies;
    const presenter = new ExternalPresenter(database, objectStorage);
    const webhooks = new WebhooksService(database, presenter, configuration.security.piiEncryptionKey, configuration.security.appKey);
    const tasks = new TasksService(
        database,
        dependencies.keyValueStore,
        dependencies.shotsService,
        dependencies.reviewsService,
        presenter,
        dependencies.cursors,
        dependencies.eventTap,
        webhooks
    );
    const uploads = new UploadsService(database, objectStorage, configuration, presenter, tasks, dependencies.cursors, webhooks);
    const comments = new CommentsService(database, presenter, tasks, uploads, dependencies.cursors, webhooks);
    const catalog = new CatalogService(database, dependencies.cursors);
    const entities = new EntitiesService(database, presenter, dependencies.cursors, webhooks, dependencies.eventTap);
    dependencies.eventTap?.bind(async (event) => {
        try {
            await webhooks.handleShotChange(event);
        } catch (error: unknown) {
            logger.warn({ err: error, event: event.type }, "failed to queue external webhook event");
        }
    });

    let lastHousekeeping = 0;
    const guarded = async (name: string, job: () => Promise<unknown>): Promise<void> => {
        try {
            await job();
        } catch (error: unknown) {
            logger.error({ err: error, job: name }, "external API maintenance step failed");
        }
    };

    return {
        presenter,
        catalog,
        entities,
        tasks,
        comments,
        uploads,
        webhooks,
        runMaintenance: async () => {
            await guarded("deliver-webhooks", () => webhooks.deliverDue());
            if (Date.now() - lastHousekeeping < housekeepingIntervalMs) {
                return;
            }
            lastHousekeeping = Date.now();
            await guarded("purge-idempotency", () => dependencies.idempotency.purgeExpired());
            await guarded("expire-uploads", () => uploads.expireUploads());
            await guarded("purge-webhook-deliveries", () => webhooks.purge());
            await guarded("purge-tombstones", async () => {
                const cutoff = new Date(Date.now() - tombstoneRetentionMs);
                await database.delete(shotTombstones).where(lt(shotTombstones.deletedAt, cutoff));
                await database.delete(entityTombstones).where(lt(entityTombstones.deletedAt, cutoff));
            });
            await guarded("purge-audit", () =>
                database.delete(externalAuditLog).where(lt(externalAuditLog.createdAt, new Date(Date.now() - auditRetentionMs)))
            );
        }
    };
}
