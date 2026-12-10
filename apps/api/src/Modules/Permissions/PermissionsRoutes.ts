import {
    effectivePermissionsSchema,
    projectSummarySchema,
    projectUserPermissionOverrideSchema,
    upsertPermissionOverrideSchema
} from "@platform/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { dataEnvelope, errorResponses, uuidSchema } from "../../Common/Http/Schemas.js";
import { actorOf, requireRole, requireUser } from "../../Common/Security/Authorization.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { Role } from "../../Domain/Roles.js";

const projectParams = z.object({ projectId: uuidSchema });
const overrideParams = z.object({ projectId: uuidSchema, userId: uuidSchema });

export const permissionsRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { permissionsService } = services;
    const security = [{ bearer: [] }];
    const staff = requireRole(Role.Supervisor);
    const adminOnly = requireRole(Role.Admin);

    application.get(
        "/projects",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["Permissions"],
                summary: "List production projects.",
                security,
                response: { 200: dataEnvelope(z.array(projectSummarySchema)), ...errorResponses }
            }
        },
        async () => ({ data: await permissionsService.listProjects() })
    );

    application.get(
        "/projects/:projectId/permissions/overrides",
        {
            preHandler: staff,
            schema: {
                tags: ["Permissions"],
                summary: "List per-user permission overrides on a project.",
                security,
                params: projectParams,
                querystring: z.object({ userId: uuidSchema.optional() }),
                response: { 200: dataEnvelope(z.array(projectUserPermissionOverrideSchema)), ...errorResponses }
            }
        },
        async (request) => ({ data: await permissionsService.listOverrides(request.params.projectId, request.query.userId) })
    );

    application.get(
        "/projects/:projectId/permissions/effective/:userId",
        {
            preHandler: staff,
            schema: {
                tags: ["Permissions"],
                summary: "Inspect resolved effective permissions for a user on a project.",
                security,
                params: overrideParams,
                response: { 200: dataEnvelope(effectivePermissionsSchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: await permissionsService.resolveEffective(request.params.projectId, request.params.userId)
        })
    );

    application.put(
        "/projects/:projectId/permissions/overrides/:userId",
        {
            preHandler: adminOnly,
            schema: {
                tags: ["Permissions"],
                summary: "Create or update tri-state permission overrides for a user on a project.",
                security,
                params: overrideParams,
                body: upsertPermissionOverrideSchema,
                response: { 200: dataEnvelope(projectUserPermissionOverrideSchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: await permissionsService.upsertOverride(actorOf(request), request.params.projectId, request.params.userId, request.body)
        })
    );

    application.delete(
        "/projects/:projectId/permissions/overrides/:userId",
        {
            preHandler: adminOnly,
            schema: {
                tags: ["Permissions"],
                summary: "Reset a user's permission overrides on a project back to inherited defaults.",
                security,
                params: overrideParams,
                response: { 204: z.null().describe("Deleted"), ...errorResponses }
            }
        },
        async (request, reply) => {
            await permissionsService.deleteOverride(actorOf(request), request.params.projectId, request.params.userId);
            return reply.status(204).send(null);
        }
    );
};
