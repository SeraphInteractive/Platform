import type { FastifyBaseLogger } from "fastify";
import type { Redis } from "ioredis";
import type { ApplicationConfiguration } from "../Configuration/ApplicationConfiguration.js";
import type { KeyValueStore } from "../Infrastructure/Cache/KeyValueStore.js";
import type { CaptchaVerifier } from "../Infrastructure/Captcha/CaptchaVerifier.js";
import type { EmailSender } from "../Infrastructure/Email/EmailSender.js";
import type { MailDomainChecker } from "../Infrastructure/Email/MailDomainChecker.js";
import type { Database } from "../Infrastructure/Database/Database.js";
import type { DiscordOAuthClient } from "../Infrastructure/Discord/DiscordOAuthClient.js";
import type { PresenceProvider } from "../Infrastructure/Discord/PresenceProvider.js";
import type { EventBus } from "../Infrastructure/Events/EventBus.js";
import type { Notifier } from "../Infrastructure/Notifications/Notification.js";
import type { NotificationLog } from "../Infrastructure/Notifications/NotificationLog.js";
import type { ObjectStorage } from "../Infrastructure/Storage/ObjectStorage.js";
import { AuthService } from "../Modules/Auth/AuthService.js";
import { TokenService } from "../Modules/Auth/TokenService.js";
import { BallotsService } from "../Modules/Ballots/BallotsService.js";
import { EntriesService } from "../Modules/Entries/EntriesService.js";
import { LeaderboardCache } from "../Modules/Leaderboards/LeaderboardCache.js";
import { LeaderboardService } from "../Modules/Leaderboards/LeaderboardService.js";
import { RoundsService } from "../Modules/Rounds/RoundsService.js";
import { CursorCodec } from "../Modules/External/Cursor.js";
import { ExternalAuditService } from "../Modules/External/ExternalAudit.js";
import { ExternalEventTap } from "../Modules/External/ExternalEventTap.js";
import { ExternalAuthenticator } from "../Modules/External/ExternalAuthenticator.js";
import { createExternalServices, type ExternalServices } from "../Modules/External/ExternalServices.js";
import { IdempotencyService } from "../Modules/External/IdempotencyService.js";
import { IntegrationService } from "../Modules/Integrations/IntegrationService.js";
import { OidcService } from "../Modules/Oidc/OidcService.js";
import { ReviewsService } from "../Modules/Shots/ReviewsService.js";
import { ShotsService } from "../Modules/Shots/ShotsService.js";
import { RaidMonitor, type RaidMonitorOptions } from "../Modules/Telemetry/RaidMonitor.js";
import { DocumentsService } from "../Modules/Documents/DocumentsService.js";
import { VerificationService } from "../Modules/Verification/VerificationService.js";
import { UsersService } from "../Modules/Users/UsersService.js";
import { AccountDeletionService } from "../Modules/Users/AccountDeletionService.js";
import { AutoModService } from "../Modules/AutoMod/AutoModService.js";
import { ScriptsService } from "../Modules/Scripts/ScriptsService.js";
import { ClaService } from "../Modules/Cla/ClaService.js";
import { PermissionsService } from "../Modules/Permissions/PermissionsService.js";
import { PiiCipher } from "../Common/Security/PiiCipher.js";
import { FeedbackService } from "../Modules/CrewFeedback/FeedbackService.js";
import { StudioInvitesService } from "../Modules/StudioInvites/StudioInvitesService.js";
import { TicketConfigService } from "../Modules/Tickets/TicketConfigService.js";
import { TicketsService } from "../Modules/Tickets/TicketsService.js";

export interface Infrastructure {
    readonly database: Database;
    readonly databasePing: () => Promise<void>;
    readonly keyValueStore: KeyValueStore;
    readonly eventBus: EventBus;
    readonly objectStorage: ObjectStorage;
    readonly discordOAuth: DiscordOAuthClient;
    readonly presenceProvider: PresenceProvider;
    readonly notifier: Notifier;
    readonly notificationLog: NotificationLog;
    readonly rateLimitRedis: Redis | undefined;
    readonly emailSender: EmailSender;
    readonly captchaVerifier: CaptchaVerifier;
    readonly mailDomainChecker: MailDomainChecker;
    dispose(): Promise<void>;
}

export interface ServiceContainerOptions {
    readonly raidMonitor?: RaidMonitorOptions;
}

export interface ServiceContainer extends Infrastructure {
    readonly configuration: ApplicationConfiguration;
    readonly tokenService: TokenService;
    readonly authService: AuthService;
    readonly usersService: UsersService;
    readonly accountDeletionService: AccountDeletionService;
    readonly roundsService: RoundsService;
    readonly leaderboardService: LeaderboardService;
    readonly entriesService: EntriesService;
    readonly ballotsService: BallotsService;
    readonly raidMonitor: RaidMonitor;
    readonly shotsService: ShotsService;
    readonly reviewsService: ReviewsService;
    readonly verificationService: VerificationService;
    readonly documentsService: DocumentsService;
    readonly autoModService: AutoModService;
    readonly scriptsService: ScriptsService;
    readonly claService: ClaService;
    readonly permissionsService: PermissionsService;
    readonly ticketConfigService: TicketConfigService;
    readonly ticketsService: TicketsService;
    readonly feedbackService: FeedbackService;
    readonly studioInvitesService: StudioInvitesService;
    readonly oidcService: OidcService;
    readonly integrationService: IntegrationService;
    readonly externalAuth: ExternalAuthenticator;
    readonly idempotency: IdempotencyService;
    readonly externalAudit: ExternalAuditService;
    readonly cursors: CursorCodec;
    readonly external: ExternalServices;
}

export function createServiceContainer(
    configuration: ApplicationConfiguration,
    infrastructure: Infrastructure,
    logger: FastifyBaseLogger,
    options: ServiceContainerOptions = {}
): ServiceContainer {
    const { database, keyValueStore, eventBus, notifier, objectStorage } = infrastructure;
    const leaderboardCache = new LeaderboardCache(keyValueStore);
    const tokenService = new TokenService(database, configuration.security, logger);
    const documentsService = new DocumentsService(database, notifier);
    const ticketConfigService = new TicketConfigService(database, notifier);
    // shot events also feed the external API webhooks
    const shotEvents = new ExternalEventTap(notifier);
    const shotsService = new ShotsService(database, shotEvents, objectStorage, configuration.storage, keyValueStore);
    const reviewsService = new ReviewsService(database, shotEvents, objectStorage);
    const oidcService = new OidcService(database, keyValueStore, configuration, logger);
    const idempotency = new IdempotencyService(database);
    const externalAudit = new ExternalAuditService(database, logger);
    const cursors = new CursorCodec(configuration.security.appKey);
    const claService = new ClaService(
        database,
        documentsService,
        keyValueStore,
        infrastructure.emailSender,
        infrastructure.mailDomainChecker,
        new PiiCipher(configuration.security.piiEncryptionKey, configuration.security.appKey),
        configuration.security.appKey,
        configuration.security.corsOrigins[0] ?? configuration.security.appUrl,
        logger
    );
    const permissionsService = new PermissionsService(database, claService);
    const raidMonitor = new RaidMonitor(database, keyValueStore, eventBus, notifier, leaderboardCache, logger, options.raidMonitor);

    return {
        ...infrastructure,
        dispose: async (): Promise<void> => {
            raidMonitor.stop();
            await infrastructure.dispose();
        },
        configuration,
        tokenService,
        authService: new AuthService(
            database,
            keyValueStore,
            infrastructure.discordOAuth,
            tokenService,
            configuration.security,
            configuration.roleAssignments,
            logger
        ),
        usersService: new UsersService(database, notifier, leaderboardCache, documentsService, tokenService),
        accountDeletionService: new AccountDeletionService(database, infrastructure.captchaVerifier, leaderboardCache, eventBus, notifier),
        roundsService: new RoundsService(database, notifier, leaderboardCache, objectStorage),
        leaderboardService: new LeaderboardService(database, leaderboardCache, eventBus, notifier, objectStorage),
        entriesService: new EntriesService(database, notifier, objectStorage, configuration.storage, leaderboardCache),
        ballotsService: new BallotsService(database, keyValueStore, eventBus, notifier, raidMonitor),
        raidMonitor,
        shotsService,
        reviewsService,
        oidcService,
        integrationService: new IntegrationService(database, configuration, logger),
        externalAuth: new ExternalAuthenticator(database, oidcService, keyValueStore, logger),
        idempotency,
        externalAudit,
        cursors,
        external: createExternalServices({
            database,
            configuration,
            keyValueStore,
            notifier,
            objectStorage,
            shotsService,
            reviewsService,
            idempotency,
            audit: externalAudit,
            cursors,
            eventTap: shotEvents,
            logger
        }),
        documentsService,
        autoModService: new AutoModService(database),
        scriptsService: new ScriptsService(database, eventBus),
        claService,
        permissionsService,
        ticketConfigService,
        ticketsService: new TicketsService(database, notifier, ticketConfigService),
        feedbackService: new FeedbackService(database, notifier, configuration.security.appKey),
        studioInvitesService: new StudioInvitesService(database),
        verificationService: new VerificationService(
            database,
            keyValueStore,
            infrastructure.emailSender,
            infrastructure.captchaVerifier,
            infrastructure.mailDomainChecker,
            configuration.security.appKey,
            logger,
            notifier
        )
    };
}
