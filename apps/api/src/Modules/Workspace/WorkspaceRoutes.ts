import {
    DepartmentSlug,
    workspaceCheckpointSchema,
    workspaceDownloadUrlsResponseSchema,
    workspaceManifestFileSchema,
    workspaceManifestResponseSchema,
    workspacePrepareResponseSchema,
    WorkspaceRootKind,
    workspaceSha256Schema,
    workspaceUploadDecisionSchema,
    workspaceUploadRequestSchema
} from "@platform/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { dataEnvelope, errorResponses, uuidSchema } from "../../Common/Http/Schemas.js";
import {
    actorOf,
    currentUser,
    requireRole,
    requireRoleOrService,
    requireSignedCla,
    requireUser
} from "../../Common/Security/Authorization.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { ForbiddenError } from "../../Common/Errors/ApplicationError.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import { buildAddonZipBuffer } from "./AddonArchive.js";

const multipartPartSchema = z.object({
    partNumber: z.number().int().positive(),
    eTag: z.string().min(1).max(256)
});

export const workspaceRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { workspaceService, tokenService } = services;
    const contributor = requireSignedCla(services.claService);
    const supervisor = requireRole(Role.Supervisor);
    const supervisorOrService = requireRoleOrService(Role.Supervisor);
    const security = [{ bearer: [] }];

    const assertContributor = (role: Role, isBlacklisted: boolean): void => {
        if (isBlacklisted || !hasAtLeast(role, Role.Contributor)) {
            throw new ForbiddenError("Contributor role approval is required to access workspace sync and the Blender add-on.");
        }
    };

    application.get(
        "/workspace/addon",
        {
            schema: {
                tags: ["Workspace"],
                summary: "Download the Project Stairway Blender add-on archive."
            }
        },
        async (_request, reply) => {
            const zipBuffer = buildAddonZipBuffer();
            return reply
                .header("Content-Type", "application/zip")
                .header("Content-Disposition", 'attachment; filename="stairway_sync.zip"')
                .header("Cache-Control", "no-store")
                .send(zipBuffer);
        }
    );

    application.post(
        "/workspace/addon-token",
        {
            preHandler: [requireUser(), contributor],
            config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
            schema: {
                tags: ["Workspace"],
                summary: "Issue a personal bearer token for the Project Stairway Blender add-on.",
                security,
                response: {
                    200: dataEnvelope(
                        z.object({
                            token: z.string(),
                            expiresAt: z.iso.datetime(),
                            username: z.string(),
                            role: z.enum(Role)
                        })
                    ),
                    ...errorResponses
                }
            }
        },
        async (request, reply) => {
            const user = currentUser(request);
            assertContributor(user.role, user.isBlacklisted);
            const issued = await tokenService.issue(user.id);
            void reply.header("Cache-Control", "private, no-store");
            return {
                data: {
                    token: issued.token,
                    expiresAt: issued.expiresAt.toISOString(),
                    username: user.discordUsername,
                    role: user.role
                }
            };
        }
    );

    application.get(
        "/workspace/manifest",
        {
            preHandler: [requireUser(), contributor],
            schema: {
                tags: ["Workspace"],
                summary: "List synced workspace entries, recent checkpoints, active claims, and pending upload requests.",
                security,
                querystring: z.object({
                    departmentSlug: z.enum(DepartmentSlug).optional(),
                    shotId: uuidSchema.optional(),
                    rootKind: z.enum(WorkspaceRootKind).optional(),
                    includeDeleted: z.coerce.boolean().optional()
                }),
                response: { 200: dataEnvelope(workspaceManifestResponseSchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            const user = currentUser(request);
            const manifest = await workspaceService.getManifest(user, request.query);
            void reply.header("Cache-Control", "private, no-store");
            return { data: manifest };
        }
    );

    application.post(
        "/workspace/download-urls",
        {
            preHandler: [requireUser(), contributor],
            schema: {
                tags: ["Workspace"],
                summary: "Create short-lived Cloudflare R2 download URLs for workspace files.",
                security,
                body: z.object({ paths: z.array(z.string().min(1).max(512)).min(1).max(200) }),
                response: { 200: dataEnvelope(workspaceDownloadUrlsResponseSchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            const user = currentUser(request);
            const items = await workspaceService.createDownloadUrls(user, request.body.paths);
            void reply.header("Cache-Control", "private, no-store");
            return { data: { items } };
        }
    );

    application.post(
        "/workspace/uploads/prepare",
        {
            preHandler: [requireUser(), contributor],
            config: { rateLimit: { max: 40, timeWindow: "1 minute" } },
            schema: {
                tags: ["Workspace"],
                summary: "Check deduplication and supervisor approval threshold, then mint R2 upload URLs.",
                security,
                body: z.object({
                    departmentSlug: z.enum(DepartmentSlug).optional(),
                    shotId: uuidSchema.nullable().optional(),
                    uploadRequestId: uuidSchema.nullable().optional(),
                    files: z.array(workspaceManifestFileSchema).min(1).max(200)
                }),
                response: { 200: dataEnvelope(workspacePrepareResponseSchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            const user = currentUser(request);
            const result = await workspaceService.prepareUploads(user, request.body);
            void reply.header("Cache-Control", "private, no-store");
            return { data: result };
        }
    );

    application.post(
        "/workspace/uploads/multipart/complete",
        {
            preHandler: [requireUser(), contributor],
            schema: {
                tags: ["Workspace"],
                summary: "Complete a multipart R2 upload session.",
                security,
                body: z.object({
                    key: z.string().min(1).max(512),
                    uploadId: z.string().min(1).max(256),
                    sha256: workspaceSha256Schema,
                    parts: z.array(multipartPartSchema).min(1).max(1000)
                }),
                response: { 200: dataEnvelope(z.object({ ok: z.literal(true) })), ...errorResponses }
            }
        },
        async (request) => {
            await workspaceService.completeMultipartUpload(currentUser(request), request.body);
            return { data: { ok: true as const } };
        }
    );

    application.post(
        "/workspace/uploads/multipart/abort",
        {
            preHandler: [requireUser(), contributor],
            schema: {
                tags: ["Workspace"],
                summary: "Abort an incomplete multipart R2 upload session.",
                security,
                body: z.object({
                    key: z.string().min(1).max(512),
                    uploadId: z.string().min(1).max(256)
                }),
                response: { 200: dataEnvelope(z.object({ ok: z.literal(true) })), ...errorResponses }
            }
        },
        async (request) => {
            await workspaceService.abortMultipartUpload(currentUser(request), request.body);
            return { data: { ok: true as const } };
        }
    );

    application.post(
        "/workspace/upload-requests",
        {
            preHandler: [requireUser(), contributor],
            config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
            schema: {
                tags: ["Workspace"],
                summary: "Request Department Supervisor DM approval for large workspace uploads (>25 MB).",
                security,
                body: z.object({
                    departmentSlug: z.enum(DepartmentSlug),
                    shotId: uuidSchema.nullable().optional(),
                    note: z.string().max(500).nullable().optional(),
                    files: z.array(workspaceManifestFileSchema).min(1).max(200)
                }),
                response: { 201: dataEnvelope(workspaceUploadRequestSchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            const created = await workspaceService.createUploadRequest(currentUser(request), request.body);
            return reply.status(201).send({ data: created });
        }
    );

    application.get(
        "/workspace/upload-requests/:requestId",
        {
            preHandler: [requireUser(), contributor],
            schema: {
                tags: ["Workspace"],
                summary: "Poll approval status for a workspace upload request.",
                security,
                params: z.object({ requestId: uuidSchema }),
                response: { 200: dataEnvelope(workspaceUploadRequestSchema), ...errorResponses }
            }
        },
        async (request) => {
            return { data: await workspaceService.getUploadRequest(currentUser(request), request.params.requestId) };
        }
    );

    application.post(
        "/workspace/upload-requests/:requestId/decision",
        {
            preHandler: supervisor,
            schema: {
                tags: ["Workspace"],
                summary: "Approve or deny a contributor's large workspace upload request.",
                security,
                params: z.object({ requestId: uuidSchema }),
                body: workspaceUploadDecisionSchema,
                response: { 200: dataEnvelope(workspaceUploadRequestSchema), ...errorResponses }
            }
        },
        async (request) => {
            const actor = actorOf(request);
            return {
                data: await workspaceService.decideUploadRequest(actor, request.params.requestId, request.body.decision, request.body.note)
            };
        }
    );

    application.post(
        "/internal/workspace/upload-requests/:requestId/decision",
        {
            preHandler: supervisorOrService,
            schema: {
                tags: ["Workspace"],
                summary: "Resolve a large workspace upload request from a Discord supervisor DM interaction.",
                security,
                params: z.object({ requestId: uuidSchema }),
                body: workspaceUploadDecisionSchema,
                response: { 200: dataEnvelope(workspaceUploadRequestSchema), ...errorResponses }
            }
        },
        async (request) => {
            const actor = actorOf(request);
            return {
                data: await workspaceService.decideUploadRequest(actor, request.params.requestId, request.body.decision, request.body.note)
            };
        }
    );

    application.post(
        "/workspace/checkpoints",
        {
            preHandler: [requireUser(), contributor],
            schema: {
                tags: ["Workspace"],
                summary: "Commit uploaded workspace objects and create a checkpoint snapshot.",
                security,
                body: z.object({
                    departmentSlug: z.enum(DepartmentSlug).optional(),
                    shotId: uuidSchema.nullable().optional(),
                    message: z.string().min(1).max(500),
                    uploadRequestId: uuidSchema.nullable().optional(),
                    warnings: z.array(z.string().max(300)).max(30).optional(),
                    files: z.array(workspaceManifestFileSchema).max(200),
                    deletedPaths: z.array(z.string().min(1).max(512)).max(200).optional()
                }),
                response: { 201: dataEnvelope(workspaceCheckpointSchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            const created = await workspaceService.commitCheckpoint(currentUser(request), request.body);
            return reply.status(201).send({ data: created });
        }
    );
};
