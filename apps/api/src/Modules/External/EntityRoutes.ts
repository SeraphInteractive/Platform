import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { errorResponses } from "../../Common/Http/Schemas.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { DifficultyTier } from "../../Domain/Enums.js";
import { externalPrincipalOf, requireScopes } from "./ExternalGuards.js";
import { checkIfMatch, csvStrings, cursorQuery, limitQuery, runIdempotent, sendCacheable, taskEtag } from "./ExternalHttp.js";
import {
    entitySchema,
    entityTombstoneSchema,
    entityTypeSchema,
    idempotencyKeyHeaderSchema,
    pageInfoSchema,
    plainTextSchema,
    taskSchema,
    taskTypeIdSchema
} from "./ExternalSchemas.js";

const entityTag = ["External entities"];
const parentIdQuery = z.union([z.literal("root"), z.uuid()]).optional();

const createEntityBody = z.strictObject({
    type: z.string().min(1).max(32),
    name: plainTextSchema(160),
    parentId: z.uuid().nullable().optional(),
    description: plainTextSchema(5000).nullable().optional(),
    data: z.record(z.string(), z.unknown()).optional()
});

const updateEntityBody = z
    .strictObject({
        name: plainTextSchema(160).optional(),
        parentId: z.uuid().nullable().optional(),
        description: plainTextSchema(5000).nullable().optional(),
        data: z.record(z.string(), z.unknown()).optional()
    })
    .refine((body) => Object.keys(body).length > 0, "at least one field is required");

const createEntityTaskBody = z.strictObject({
    taskType: taskTypeIdSchema,
    title: plainTextSchema(255).optional(),
    key: z
        .string()
        .min(1)
        .max(50)
        .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u)
        .optional(),
    difficulty: z.enum(DifficultyTier).optional(),
    description: plainTextSchema(5000).nullable().optional(),
    departmentId: z.uuid().nullable().optional(),
    sceneNumber: z.number().int().positive().max(100_000).nullable().optional()
});

export const entityRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const entitiesService = services.external.entities;

    application.get(
        "/entity-types",
        {
            preHandler: requireScopes("catalog:read"),
            schema: {
                tags: ["External catalogue"],
                summary: "List supported production entity types and hierarchy rules.",
                response: { 200: z.object({ data: z.array(entityTypeSchema) }), ...errorResponses }
            }
        },
        async (request, reply) => sendCacheable(request, reply, { data: await entitiesService.listTypes() })
    );

    application.get(
        "/projects/:projectId/entities",
        {
            preHandler: requireScopes("catalog:read"),
            schema: {
                tags: entityTag,
                summary: "List entities (shots, sequences, characters, props, environments) in a project.",
                params: z.object({ projectId: z.uuid() }),
                querystring: z.object({
                    type: csvStrings.pipe(z.array(z.string().min(1).max(32)).max(20)).optional(),
                    parentId: parentIdQuery,
                    q: z.string().trim().min(1).max(120).optional(),
                    updatedSince: z.coerce.date().optional(),
                    include: csvStrings.pipe(z.array(z.enum(["deleted"])).max(2)).optional(),
                    sort: z.string().max(24).optional(),
                    limit: limitQuery,
                    cursor: cursorQuery
                }),
                response: {
                    200: z.object({ data: z.array(z.union([entitySchema, entityTombstoneSchema])), page: pageInfoSchema }),
                    ...errorResponses
                }
            }
        },
        async (request) => entitiesService.list(externalPrincipalOf(request), request.params.projectId, request.query)
    );

    application.post(
        "/projects/:projectId/entities",
        {
            preHandler: requireScopes("entities:write"),
            schema: {
                tags: entityTag,
                summary: "Create an entity inside a project.",
                headers: idempotencyKeyHeaderSchema,
                params: z.object({ projectId: z.uuid() }),
                body: createEntityBody,
                response: { 201: z.object({ data: entitySchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const entity = await entitiesService.create(principal, request.params.projectId, request.body);
                await services.externalAudit.record(principal, "entity.create", request, { type: "entity", id: entity.id });
                return { status: 201, body: { data: entity } };
            });
            void reply.header("Location", `/external/v1/entities/${body.data.id}`);
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );

    application.get(
        "/entities/:entityId",
        {
            preHandler: requireScopes("catalog:read"),
            schema: {
                tags: entityTag,
                summary: "Get one entity with its parent and task counts.",
                params: z.object({ entityId: z.uuid() }),
                response: { 200: z.object({ data: entitySchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const entity = await entitiesService.get(externalPrincipalOf(request), request.params.entityId);
            void reply.header("ETag", taskEtag(entity.version));
            return { data: entity };
        }
    );

    application.patch(
        "/entities/:entityId",
        {
            preHandler: requireScopes("entities:write"),
            schema: {
                tags: entityTag,
                summary: "Update an entity's name, parent link, description, or metadata.",
                params: z.object({ entityId: z.uuid() }),
                body: updateEntityBody,
                response: { 200: z.object({ data: entitySchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const entity = await entitiesService.update(principal, request.params.entityId, request.body, (version) => {
                checkIfMatch(request, principal.client.requireIfMatch, version);
            });
            await services.externalAudit.record(principal, "entity.update", request, { type: "entity", id: entity.id });
            void reply.header("ETag", taskEtag(entity.version));
            return { data: entity };
        }
    );

    application.delete(
        "/entities/:entityId",
        {
            preHandler: requireScopes("entities:write"),
            schema: {
                tags: entityTag,
                summary: "Delete an entity and record a tombstone for incremental sync.",
                params: z.object({ entityId: z.uuid() }),
                response: { 204: z.null(), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            await entitiesService.delete(principal, request.params.entityId, (version) => {
                checkIfMatch(request, principal.client.requireIfMatch, version);
            });
            await services.externalAudit.record(principal, "entity.delete", request, { type: "entity", id: request.params.entityId });
            return reply.status(204).send(null);
        }
    );

    application.get(
        "/entities/:entityId/tasks",
        {
            preHandler: requireScopes("tasks:read"),
            schema: {
                tags: entityTag,
                summary: "List all tasks belonging to an entity (optionally including descendant entities).",
                params: z.object({ entityId: z.uuid() }),
                querystring: z.object({
                    includeDescendants: z.coerce.boolean().optional(),
                    limit: limitQuery,
                    cursor: cursorQuery
                }),
                response: { 200: z.object({ data: z.array(taskSchema), page: pageInfoSchema }), ...errorResponses }
            }
        },
        async (request) => entitiesService.listTasks(externalPrincipalOf(request), request.params.entityId, request.query)
    );

    application.post(
        "/entities/:entityId/tasks",
        {
            preHandler: requireScopes("entities:write"),
            schema: {
                tags: entityTag,
                summary: "Create a work task linked to an entity.",
                headers: idempotencyKeyHeaderSchema,
                params: z.object({ entityId: z.uuid() }),
                body: createEntityTaskBody,
                response: { 201: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const task = await entitiesService.createTask(principal, request.params.entityId, request.body);
                await services.externalAudit.record(principal, "entity.task.create", request, { type: "task", id: task.id });
                return { status: 201, body: { data: task } };
            });
            void reply.header("Location", `/external/v1/tasks/${body.data.id}`);
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );
};
