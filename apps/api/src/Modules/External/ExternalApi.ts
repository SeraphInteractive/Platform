import { effectivePermissionsSchema, Role, Specialty } from "@platform/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { BadRequestError, ErrorCode, ForbiddenError } from "../../Common/Errors/ApplicationError.js";
import { dataEnvelope, errorResponses } from "../../Common/Http/Schemas.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { hasAtLeast } from "../../Domain/Roles.js";
import { assertProjectVisible, externalPrincipalOf, requireScopes } from "./ExternalGuards.js";
import { externalResourceRoutes } from "./ExternalResourceRoutes.js";

export const externalApiPrefix = "/external/v1";

const whoamiSchema = z.object({
    kind: z.enum(["user", "integration"]),
    credential: z.enum(["oidc", "client_credentials", "api_key"]),
    client: z.object({ clientId: z.string(), name: z.string(), isSandbox: z.boolean() }),
    user: z
        .object({
            id: z.string().uuid(),
            username: z.string(),
            role: z.enum(Role),
            specialties: z.array(z.enum(Specialty)),
            isBlacklisted: z.boolean(),
            departmentSlugs: z.array(z.string())
        })
        .nullable(),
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
                    user:
                        principal.user === null
                            ? null
                            : {
                                  id: principal.user.id,
                                  username: principal.user.discordUsername,
                                  role: principal.user.role,
                                  specialties: [...principal.user.specialties],
                                  isBlacklisted: principal.user.isBlacklisted,
                                  departmentSlugs: await services.permissionsService.inheritedDepartmentsForUser(principal.user)
                              },
                    scopes: [...principal.scopes].sort(),
                    projectIds: [...principal.client.projectIds],
                    departmentIds: [...principal.client.departmentIds]
                }
            };
        }
    );

    application.get(
        "/projects/:projectId/permissions/effective",
        {
            preHandler: requireScopes("catalog:read"),
            schema: {
                tags: ["Meta"],
                summary:
                    "Resolve effective Clustta/Stairway permissions for a user on a project (group + department + claim + user ID overrides).",
                params: z.object({ projectId: z.uuid() }),
                querystring: z.object({ userId: z.uuid().optional() }),
                response: { 200: dataEnvelope(effectivePermissionsSchema), ...errorResponses }
            }
        },
        async (request) => {
            const principal = externalPrincipalOf(request);
            assertProjectVisible(principal, request.params.projectId);
            let targetUserId = request.query.userId;
            if (targetUserId === undefined) {
                if (principal.user === null) {
                    throw new BadRequestError("userId query parameter is required for machine credentials.", ErrorCode.BadRequest, [
                        { path: "query.userId", message: "required for machine credentials" }
                    ]);
                }
                targetUserId = principal.user.id;
            } else if (principal.user !== null && targetUserId !== principal.user.id && !hasAtLeast(principal.user.role, Role.Supervisor)) {
                throw new ForbiddenError("Only supervisors, admins, or integration credentials can inspect another user's permissions.");
            }
            return {
                data: await services.permissionsService.resolveEffective(
                    request.params.projectId,
                    targetUserId,
                    principal.client.departmentIds
                )
            };
        }
    );

    await application.register(externalResourceRoutes, { services });
};
