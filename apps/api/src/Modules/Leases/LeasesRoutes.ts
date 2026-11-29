import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { ConflictError } from "../../Common/Errors/ApplicationError.js";
import { dataEnvelope, errorResponses } from "../../Common/Http/Schemas.js";
import { requireService } from "../../Common/Security/Authorization.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";

export const minimumLeaseSeconds = 5;
export const maximumLeaseSeconds = 120;

const leaseNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/u, "must be a lowercase lease name");
const leaseHolderSchema = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/u, "must be a lease holder identifier");
const leaseTtlSchema = z
    .number()
    .int()
    .transform((value) => Math.min(maximumLeaseSeconds, Math.max(minimumLeaseSeconds, value)));

const leaseSchema = z.object({
    name: leaseNameSchema,
    holder: leaseHolderSchema,
    ttlSeconds: z.number().int()
});

const releaseSchema = z.object({
    name: leaseNameSchema,
    released: z.boolean()
});

function leaseKey(name: string): string {
    return `lease:${name}`;
}

export const leasesRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { keyValueStore } = services;
    const security = [{ bearer: [] }];
    const service = requireService();

    application.put(
        "/internal/leases/:name",
        {
            preHandler: service,
            logLevel: "warn",
            schema: {
                tags: ["Leases"],
                summary: "Acquire or renew an exclusive lease for a singleton worker.",
                security,
                params: z.object({ name: leaseNameSchema }),
                body: z.object({ holder: leaseHolderSchema, ttlSeconds: leaseTtlSchema }),
                response: { 200: dataEnvelope(leaseSchema), ...errorResponses }
            }
        },
        async (request) => {
            const { name } = request.params;
            const { holder, ttlSeconds } = request.body;
            if (!(await keyValueStore.acquireLease(leaseKey(name), holder, ttlSeconds))) {
                throw new ConflictError("The lease is held by another worker.");
            }
            return { data: { name, holder, ttlSeconds } };
        }
    );

    application.delete(
        "/internal/leases/:name",
        {
            preHandler: service,
            logLevel: "warn",
            schema: {
                tags: ["Leases"],
                summary: "Release a lease held by the caller.",
                security,
                params: z.object({ name: leaseNameSchema }),
                body: z.object({ holder: leaseHolderSchema }),
                response: { 200: dataEnvelope(releaseSchema), ...errorResponses }
            }
        },
        async (request) => {
            const { name } = request.params;
            const released = await keyValueStore.releaseLease(leaseKey(name), request.body.holder);
            return { data: { name, released } };
        }
    );
};
