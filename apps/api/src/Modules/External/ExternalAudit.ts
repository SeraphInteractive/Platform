import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import type { Database } from "../../Infrastructure/Database/Database.js";
import { externalAuditLog } from "../../Infrastructure/Database/Schema.js";
import type { ExternalPrincipal } from "./ExternalTypes.js";

export interface AuditTarget {
    readonly type: string;
    readonly id: string;
}

export class ExternalAuditService {
    public constructor(
        private readonly database: Database,
        private readonly logger: FastifyBaseLogger
    ) {}

    /** Records a write. Never throws: an audit outage must not turn into a data outage, but it is logged loudly. */
    public async record(
        principal: ExternalPrincipal | null,
        action: string,
        request: FastifyRequest,
        target?: AuditTarget,
        actingUserId?: string
    ): Promise<void> {
        try {
            await this.database.insert(externalAuditLog).values({
                principalKind: principal?.kind ?? "anonymous",
                principalId: actingUserId ?? principal?.user?.id ?? principal?.client.id ?? "none",
                clientId: principal?.client.id ?? null,
                action,
                targetType: target?.type ?? null,
                targetId: target?.id ?? null,
                ip: request.ip,
                requestId: request.id
            });
        } catch (error: unknown) {
            this.logger.error({ err: error, action }, "failed to write external audit record");
        }
    }
}
