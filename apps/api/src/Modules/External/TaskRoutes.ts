import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { errorResponses } from "../../Common/Http/Schemas.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { assertScopes, externalPrincipalOf, requireScopes } from "./ExternalGuards.js";
import { csvStrings, cursorQuery, limitQuery, runIdempotent, taskEtag, weakEtag } from "./ExternalHttp.js";
import {
    commentSchema,
    difficultySchema,
    idempotencyKeyHeaderSchema,
    onBehalfOfSchema,
    pageInfoSchema,
    plainTextSchema,
    previewSchema,
    taskSchema,
    taskStatusSchema,
    taskTombstoneSchema,
    taskTypeIdSchema
} from "./ExternalSchemas.js";

const tag = ["External tasks"];
const taskRef = z.string().regex(/^[A-Za-z0-9._-]{1,50}$/u, "must be a task UUID or key");
const timestampQuery = z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .optional();
const sortValues = [
    "scene",
    "-scene",
    "key",
    "-key",
    "updatedAt",
    "-updatedAt",
    "deadlineAt",
    "-deadlineAt",
    "createdAt",
    "-createdAt"
] as const;

const listQuery = z.object({
    limit: limitQuery,
    cursor: cursorQuery,
    projectId: csvStrings.pipe(z.array(z.uuid()).max(20)).optional(),
    departmentId: csvStrings.pipe(z.array(z.uuid()).max(20)).optional(),
    entityId: csvStrings.pipe(z.array(z.uuid()).max(20)).optional(),
    taskType: csvStrings.pipe(z.array(taskTypeIdSchema).max(20)).optional(),
    status: csvStrings.pipe(z.array(taskStatusSchema).max(5)).optional(),
    difficulty: csvStrings.pipe(z.array(difficultySchema).max(4)).optional(),
    sceneId: csvStrings.pipe(z.array(z.uuid()).max(50)).optional(),
    scene: csvStrings.pipe(z.array(z.coerce.number().int().min(1).max(100_000)).max(50)).optional(),
    assignee: z.union([z.uuid(), z.enum(["me", "unassigned"])]).optional(),
    key: z.string().min(1).max(50).optional(),
    q: z.string().min(2).max(80).optional(),
    updatedSince: timestampQuery,
    include: csvStrings.pipe(z.array(z.enum(["deleted"])).max(1)).optional(),
    sort: z.enum(sortValues).optional()
});

const statusBody = z.strictObject({
    status: taskStatusSchema,
    assigneeId: z.uuid().optional(),
    note: plainTextSchema(2000).optional(),
    onBehalfOf: onBehalfOfSchema.optional()
});

const assignBody = z.strictObject({
    assigneeId: z.uuid().nullable(),
    note: plainTextSchema(2000).nullable().optional(),
    onBehalfOf: onBehalfOfSchema.optional()
});

const optionalNoteBody = z.strictObject({
    note: plainTextSchema(2000).nullable().optional(),
    reason: plainTextSchema(2000).nullable().optional(),
    onBehalfOf: onBehalfOfSchema.optional()
});

const revisionBody = z.strictObject({
    note: plainTextSchema(2000),
    onBehalfOf: onBehalfOfSchema.optional()
});

const createCommentBody = z.strictObject({
    body: plainTextSchema(4000),
    attachmentUploadIds: z
        .array(z.uuid())
        .max(5)
        .refine((ids) => new Set(ids).size === ids.length, "must not contain duplicates")
        .optional(),
    onBehalfOf: onBehalfOfSchema.optional()
});

const attachPreviewBody = z.strictObject({
    uploadId: z.uuid(),
    comment: plainTextSchema(4000).optional(),
    onBehalfOf: onBehalfOfSchema.optional()
});

/** Tasks, their comments and their previews. */
export const taskRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const external = services.external;

    application.get(
        "/tasks",
        {
            preHandler: requireScopes("tasks:read"),
            schema: {
                tags: tag,
                summary: "List GrabBox tasks.",
                querystring: listQuery,
                response: {
                    200: z.object({ data: z.array(z.union([taskSchema, taskTombstoneSchema])), page: pageInfoSchema }),
                    ...errorResponses
                }
            }
        },
        async (request) => external.tasks.list(externalPrincipalOf(request), request.query)
    );

    application.get(
        "/tasks/:taskId",
        {
            preHandler: requireScopes("tasks:read"),
            schema: {
                tags: tag,
                summary: "Get a task by UUID or key.",
                params: z.object({ taskId: taskRef }),
                response: { 200: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const task = await external.tasks.get(externalPrincipalOf(request), request.params.taskId);
            void reply.header("ETag", taskEtag(task.version));
            return { data: task };
        }
    );

    application.put(
        "/tasks/:taskId/status",
        {
            preHandler: requireScopes("tasks:write"),
            schema: {
                tags: tag,
                summary: "Change a task's status.",
                params: z.object({ taskId: taskRef }),
                body: statusBody,
                response: { 200: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const task = await external.tasks.setStatus(principal, request.params.taskId, request.body, request);
                await services.externalAudit.record(principal, `task.status.${request.body.status}`, request, {
                    type: "task",
                    id: task.id
                });
                return { status: 200, body: { data: task } };
            });
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );

    application.post(
        "/tasks/:taskId/claim",
        {
            preHandler: requireScopes("tasks:write"),
            schema: {
                tags: tag,
                summary: "Claim an available task for the authenticated user.",
                headers: idempotencyKeyHeaderSchema,
                params: z.object({ taskId: taskRef }),
                response: { 200: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const task = await external.tasks.claimAction(principal, request.params.taskId, request);
                await services.externalAudit.record(principal, "task.claim", request, { type: "task", id: task.id });
                return { status: 200, body: { data: task } };
            });
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );

    application.post(
        "/tasks/:taskId/assign",
        {
            preHandler: requireScopes("tasks:write"),
            schema: {
                tags: tag,
                summary: "Assign, reassign, or unassign a task (supervisors, admins, or integration credentials).",
                headers: idempotencyKeyHeaderSchema,
                params: z.object({ taskId: taskRef }),
                body: assignBody,
                response: { 200: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const task = await external.tasks.assignAction(principal, request.params.taskId, request.body, request);
                await services.externalAudit.record(principal, "task.assign", request, { type: "task", id: task.id });
                return { status: 200, body: { data: task } };
            });
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );

    application.post(
        "/tasks/:taskId/release",
        {
            preHandler: requireScopes("tasks:write"),
            schema: {
                tags: tag,
                summary: "Release a claimed task back to the available pool.",
                headers: idempotencyKeyHeaderSchema,
                params: z.object({ taskId: taskRef }),
                body: optionalNoteBody.nullish(),
                response: { 200: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const note = request.body?.note ?? request.body?.reason ?? null;
                const task = await external.tasks.releaseAction(principal, request.params.taskId, note, request);
                await services.externalAudit.record(principal, "task.release", request, { type: "task", id: task.id });
                return { status: 200, body: { data: task } };
            });
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );

    application.post(
        "/tasks/:taskId/submit",
        {
            preHandler: requireScopes("tasks:write"),
            schema: {
                tags: tag,
                summary: "Submit a claimed task for supervisor review (requires an attached video preview).",
                headers: idempotencyKeyHeaderSchema,
                params: z.object({ taskId: taskRef }),
                body: optionalNoteBody.nullish(),
                response: { 200: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const task = await external.tasks.submitAction(principal, request.params.taskId, request.body?.note ?? null, request);
                await services.externalAudit.record(principal, "task.submit", request, { type: "task", id: task.id });
                return { status: 200, body: { data: task } };
            });
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );

    application.post(
        "/tasks/:taskId/approve",
        {
            preHandler: requireScopes("tasks:write", "tasks:review"),
            schema: {
                tags: tag,
                summary: "Approve a submitted task.",
                headers: idempotencyKeyHeaderSchema,
                params: z.object({ taskId: taskRef }),
                body: optionalNoteBody.nullish(),
                response: { 200: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const task = await external.tasks.approveAction(principal, request.params.taskId, request.body?.note ?? null, request);
                await services.externalAudit.record(principal, "task.approve", request, { type: "task", id: task.id });
                return { status: 200, body: { data: task } };
            });
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );

    application.post(
        "/tasks/:taskId/request-revision",
        {
            preHandler: requireScopes("tasks:write", "tasks:review"),
            schema: {
                tags: tag,
                summary: "Send a submitted task back for revision with a required note.",
                headers: idempotencyKeyHeaderSchema,
                params: z.object({ taskId: taskRef }),
                body: revisionBody,
                response: { 200: z.object({ data: taskSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const task = await external.tasks.requestRevisionAction(principal, request.params.taskId, request.body.note, request);
                await services.externalAudit.record(principal, "task.request_revision", request, { type: "task", id: task.id });
                return { status: 200, body: { data: task } };
            });
            void reply.header("ETag", taskEtag(body.data.version));
            return body;
        }
    );

    application.get(
        "/tasks/:taskId/comments",
        {
            preHandler: requireScopes("tasks:read"),
            schema: {
                tags: tag,
                summary: "List comments on a task, oldest first.",
                params: z.object({ taskId: taskRef }),
                querystring: z.object({ limit: limitQuery, cursor: cursorQuery, createdSince: timestampQuery }),
                response: { 200: z.object({ data: z.array(commentSchema), page: pageInfoSchema }), ...errorResponses }
            }
        },
        async (request) => external.comments.list(externalPrincipalOf(request), request.params.taskId, request.query)
    );

    application.get(
        "/tasks/:taskId/comments/:commentId",
        {
            preHandler: requireScopes("tasks:read"),
            schema: {
                tags: tag,
                summary: "Get a comment.",
                params: z.object({ taskId: taskRef, commentId: z.uuid() }),
                response: { 200: z.object({ data: commentSchema }), ...errorResponses }
            }
        },
        async (request) => ({
            data: await external.comments.get(externalPrincipalOf(request), request.params.taskId, request.params.commentId)
        })
    );

    application.post(
        "/tasks/:taskId/comments",
        {
            preHandler: requireScopes("comments:write"),
            schema: {
                tags: tag,
                summary: "Post a comment, optionally with preview attachments.",
                params: z.object({ taskId: taskRef }),
                body: createCommentBody,
                response: { 201: z.object({ data: commentSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            if ((request.body.attachmentUploadIds?.length ?? 0) > 0) {
                assertScopes(principal, "files:write");
            }
            const body = await runIdempotent(services, request, reply, async () => {
                const { view, shot } = await external.comments.create(principal, request.params.taskId, request.body);
                await services.externalAudit.record(principal, "comment.create", request, { type: "comment", id: view.id });
                return { status: 201, body: { data: view, taskId: shot.id } };
            });
            void reply.header("Location", `/external/v1/tasks/${body.taskId}/comments/${body.data.id}`);
            void reply.header("ETag", weakEtag(body.data));
            return { data: body.data };
        }
    );

    application.get(
        "/tasks/:taskId/previews",
        {
            preHandler: requireScopes("tasks:read"),
            schema: {
                tags: tag,
                summary: "List previews attached to a task, newest first.",
                params: z.object({ taskId: taskRef }),
                querystring: z.object({ limit: limitQuery, cursor: cursorQuery }),
                response: { 200: z.object({ data: z.array(previewSchema), page: pageInfoSchema }), ...errorResponses }
            }
        },
        async (request) => external.uploads.listPreviews(externalPrincipalOf(request), request.params.taskId, request.query)
    );

    application.get(
        "/tasks/:taskId/previews/:previewId",
        {
            preHandler: requireScopes("tasks:read"),
            schema: {
                tags: tag,
                summary: "Get one preview with a fresh signed download URL.",
                params: z.object({ taskId: taskRef, previewId: z.uuid() }),
                response: { 200: z.object({ data: previewSchema }), ...errorResponses }
            }
        },
        async (request) => ({
            data: await external.uploads.getPreview(externalPrincipalOf(request), request.params.taskId, request.params.previewId)
        })
    );

    application.post(
        "/tasks/:taskId/previews",
        {
            preHandler: requireScopes("files:write", "tasks:write"),
            schema: {
                tags: tag,
                summary: "Attach a ready upload to a task as a preview.",
                params: z.object({ taskId: taskRef }),
                body: attachPreviewBody,
                response: { 201: z.object({ data: previewSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const { preview, shot } = await external.uploads.attachPreview(principal, request.params.taskId, request.body);
                const [view] = await external.presenter.previews([preview]);
                await services.externalAudit.record(principal, "preview.attach", request, { type: "preview", id: preview.id });
                return { status: 201, body: { data: view, taskId: shot.id } };
            });
            if (body.data === undefined) {
                throw new Error("Preview view missing.");
            }
            void reply.header("Location", `/external/v1/tasks/${body.taskId}/previews/${body.data.id}`);
            void reply.header("ETag", weakEtag(body.data.id));
            return { data: body.data };
        }
    );
};
