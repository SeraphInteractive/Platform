import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { dataEnvelope, errorResponses } from "../../Common/Http/Schemas.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { externalPrincipalOf } from "./ExternalGuards.js";
import { externalResourceRoutes } from "./ExternalResourceRoutes.js";

export const externalApiPrefix = "/external/v1";

const whoamiSchema = z.object({
    kind: z.enum(["user", "integration"]),
    credential: z.enum(["oidc", "client_credentials", "api_key"]),
    client: z.object({ clientId: z.string(), name: z.string(), isSandbox: z.boolean() }),
    user: z.object({ id: z.string().uuid(), username: z.string() }).nullable(),
    scopes: z.array(z.string()),
    projectIds: z.array(z.string().uuid()),
    departmentIds: z.array(z.string().uuid())
});

/** `/external/v1`: authenticates every request with an OIDC access token or an API key before any route runs. */
export const externalApiRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    application.addHook("onRequest", async (request, reply) => {
        void reply.header("Cache-Control", "private, no-store");
        request.externalPrincipal = await services.externalAuth.authenticate(request);
    });

    application.get(
        "/whoami",
        {
            schema: {
                tags: ["Meta"],
                summary: "Describe the credential making this request.",
                response: { 200: dataEnvelope(whoamiSchema), ...errorResponses }
            }
        },
        async (request) => {
            const principal = externalPrincipalOf(request);
            return {
                data: {
                    kind: principal.kind,
                    credential: principal.credential,
                    client: { clientId: principal.client.clientId, name: principal.client.name, isSandbox: principal.client.isSandbox },
                    user: principal.user === null ? null : { id: principal.user.id, username: principal.user.discordUsername },
                    scopes: [...principal.scopes].sort(),
                    projectIds: [...principal.client.projectIds],
                    departmentIds: [...principal.client.departmentIds]
                }
            };
        }
    );

    await application.register(externalResourceRoutes, { services });
};
