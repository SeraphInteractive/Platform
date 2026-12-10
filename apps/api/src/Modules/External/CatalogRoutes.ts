import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { errorResponses } from "../../Common/Http/Schemas.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { externalPrincipalOf, requireScopes } from "./ExternalGuards.js";
import { csvStrings, cursorQuery, limitQuery, sendCacheable } from "./ExternalHttp.js";
import {
    departmentSchema,
    difficultyTierSchema,
    pageInfoSchema,
    projectSchema,
    sceneSchema,
    statusSchema,
    taskTypeSchema
} from "./ExternalSchemas.js";

const tag = ["External catalog"];
const timestampQuery = z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .optional();

/** Catalogue endpoints: cacheable reference data with `ETag` / `If-None-Match`. */
export const catalogRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const catalog = services.external.catalog;
    application.addHook("preHandler", requireScopes("catalog:read"));

    application.get(
        "/projects",
        {
            schema: {
                tags: tag,
                summary: "List projects visible to the credential.",
                querystring: z.object({ limit: limitQuery, cursor: cursorQuery, q: z.string().min(1).max(80).optional() }),
                response: { 200: z.object({ data: z.array(projectSchema), page: pageInfoSchema }), ...errorResponses }
            }
        },
        async (request, reply) => sendCacheable(request, reply, await catalog.listProjects(externalPrincipalOf(request), request.query))
    );

    application.get(
        "/projects/:projectId",
        {
            schema: {
                tags: tag,
                summary: "Get a project.",
                params: z.object({ projectId: z.uuid() }),
                response: { 200: z.object({ data: projectSchema }), ...errorResponses }
            }
        },
        async (request, reply) =>
            sendCacheable(request, reply, { data: await catalog.getProject(externalPrincipalOf(request), request.params.projectId) })
    );

    application.get(
        "/scenes",
        {
            schema: {
                tags: tag,
                summary: "List scenes.",
                querystring: z.object({
                    limit: limitQuery,
                    cursor: cursorQuery,
                    projectId: csvStrings.pipe(z.array(z.uuid()).max(20)).optional(),
                    departmentId: z.uuid().optional(),
                    q: z.string().min(2).max(80).optional(),
                    updatedSince: timestampQuery
                }),
                response: { 200: z.object({ data: z.array(sceneSchema), page: pageInfoSchema }), ...errorResponses }
            }
        },
        async (request, reply) => sendCacheable(request, reply, await catalog.listScenes(externalPrincipalOf(request), request.query))
    );

    application.get(
        "/scenes/:sceneId",
        {
            schema: {
                tags: tag,
                summary: "Get a scene.",
                params: z.object({ sceneId: z.uuid() }),
                response: { 200: z.object({ data: sceneSchema }), ...errorResponses }
            }
        },
        async (request, reply) =>
            sendCacheable(request, reply, { data: await catalog.getScene(externalPrincipalOf(request), request.params.sceneId) })
    );

    application.get(
        "/task-types",
        {
            schema: {
                tags: tag,
                summary: "List task types.",
                querystring: z.object({
                    departmentId: z.uuid().optional(),
                    forEntity: z.enum(["shot", "asset", "sequence", "character", "prop", "environment"]).optional()
                }),
                response: { 200: z.object({ data: z.array(taskTypeSchema) }), ...errorResponses }
            }
        },
        async (request, reply) =>
            sendCacheable(request, reply, { data: await catalog.taskTypes(request.query.departmentId, request.query.forEntity) })
    );

    application.get(
        "/statuses",
        {
            schema: {
                tags: tag,
                summary: "List task statuses and their transitions.",
                response: { 200: z.object({ data: z.array(statusSchema) }), ...errorResponses }
            }
        },
        async (request, reply) => sendCacheable(request, reply, { data: catalog.statuses() })
    );

    application.get(
        "/departments",
        {
            schema: {
                tags: tag,
                summary: "List departments.",
                response: { 200: z.object({ data: z.array(departmentSchema) }), ...errorResponses }
            }
        },
        async (request, reply) => sendCacheable(request, reply, { data: await catalog.departments(externalPrincipalOf(request)) })
    );

    application.get(
        "/difficulties",
        {
            schema: {
                tags: tag,
                summary: "List difficulty tiers.",
                response: { 200: z.object({ data: z.array(difficultyTierSchema) }), ...errorResponses }
            }
        },
        async (request, reply) => sendCacheable(request, reply, { data: catalog.difficulties() })
    );
};
