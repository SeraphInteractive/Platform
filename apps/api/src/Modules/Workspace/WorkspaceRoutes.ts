import {
    addonSessionSchema,
    DepartmentSlug,
    updateWorkspaceDepartmentPolicySchema,
    updateWorkspaceStudioPolicySchema,
    updateWorkspaceUserPolicySchema,
    workspaceCheckpointSchema,
    workspaceDeletedFileSchema,
    workspaceDepartmentPolicySchema,
    workspaceDownloadUrlsResponseSchema,
    workspaceManifestFileSchema,
    workspaceManifestResponseSchema,
    workspacePolicyOverviewSchema,
    workspacePrepareResponseSchema,
    WorkspaceRootKind,
    workspaceSha256Schema,
    workspaceStudioPolicySchema,
    workspaceUploadDecisionSchema,
    workspaceUploadRequestSchema,
    workspaceUserPolicySchema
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
import { ErrorCode, ForbiddenError, UnauthorizedError } from "../../Common/Errors/ApplicationError.js";
import { generateSecret, pkceChallengePattern, pkceVerifierPattern, sha256Hex, verifyPkceS256 } from "../../Common/Security/Secrets.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import { buildAddonZipBuffer } from "./AddonArchive.js";
import { addonArchiveFilename } from "./AddonBundle.js";

const multipartPartSchema = z.object({
    partNumber: z.number().int().positive(),
    eTag: z.string().min(1).max(256)
});

const addonCodeTtlSeconds = 120;

export const workspaceRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { workspaceService, tokenService, keyValueStore, usersService, claService } = services;
    const contributor = requireSignedCla(claService);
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
                .header("Content-Disposition", `attachment; filename="${addonArchiveFilename}"`)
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
            await workspaceService.assertNotFrozen(user);
            const issued = await tokenService.issue(user.id, "workspace");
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

    application.post(
        "/workspace/addon-code",
        {
            preHandler: [requireUser(), contributor],
            config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
            schema: {
                tags: ["Workspace"],
                summary: "Issue a short-lived one-time PKCE-bound code for loopback exchange into a scoped add-on token.",
                security,
                body: z.object({
                    codeChallenge: z.string().regex(pkceChallengePattern)
                }),
                response: {
                    200: dataEnvelope(z.object({ code: z.string(), expiresAt: z.iso.datetime() })),
                    ...errorResponses
                }
            }
        },
        async (request, reply) => {
            const user = currentUser(request);
            assertContributor(user.role, user.isBlacklisted);
            await workspaceService.assertNotFrozen(user);
            const code = generateSecret("adc_");
            const expiresAt = new Date(Date.now() + addonCodeTtlSeconds * 1000);
            await keyValueStore.set(
                `addon-code:${sha256Hex(code)}`,
                JSON.stringify({ userId: user.id, codeChallenge: request.body.codeChallenge }),
                addonCodeTtlSeconds
            );
            void reply.header("Cache-Control", "private, no-store");
            return { data: { code, expiresAt: expiresAt.toISOString() } };
        }
    );

    application.post(
        "/workspace/addon-token/exchange",
        {
            config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
            schema: {
                tags: ["Workspace"],
                summary: "Exchange a single-use add-on code + PKCE verifier for a scoped workspace bearer token.",
                body: z.object({
                    code: z.string().min(8).max(200),
                    codeVerifier: z.string().regex(pkceVerifierPattern)
                }),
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
            const raw = await keyValueStore.take(`addon-code:${sha256Hex(request.body.code.trim())}`);
            if (raw === null) {
                throw new UnauthorizedError("Add-on authorization code is invalid or expired.");
            }
            const parsed = JSON.parse(raw) as { userId?: string; codeChallenge?: string };
            if (!parsed.userId || !parsed.codeChallenge || !verifyPkceS256(request.body.codeVerifier, parsed.codeChallenge)) {
                throw new UnauthorizedError("Add-on authorization verification failed.");
            }
            const user = await usersService.findById(parsed.userId);
            if (user === null) {
                throw new UnauthorizedError("Account no longer exists.");
            }
            assertContributor(user.role, user.isBlacklisted);
            await workspaceService.assertNotFrozen(user);
            if (!(await claService.hasActiveAgreement(user.id))) {
                throw new ForbiddenError("Sign the contributor license agreement first.", ErrorCode.ClaRequired);
            }
            const issued = await tokenService.issue(user.id, "workspace");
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
        "/workspace/addon-sessions",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["Workspace"],
                summary: "List active Blender add-on bearer sessions for the current user.",
                security,
                response: {
                    200: dataEnvelope(
                        z.object({
                            items: z.array(addonSessionSchema)
                        })
                    ),
                    ...errorResponses
                }
            }
        },
        async (request, reply) => {
            const rows = await tokenService.listActiveWorkspaceTokens(currentUser(request).id);
            void reply.header("Cache-Control", "private, no-store");
            return {
                data: {
                    items: rows.map((row) => ({
                        id: row.id,
                        createdAt: row.createdAt.toISOString(),
                        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
                        expiresAt: row.expiresAt.toISOString()
                    }))
                }
            };
        }
    );

    application.delete(
        "/workspace/addon-sessions",
        {
            preHandler: requireUser(),
            config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
            schema: {
                tags: ["Workspace"],
                summary: "Revoke all active Blender add-on sessions for the current user.",
                security,
                response: {
                    200: dataEnvelope(z.object({ revokedCount: z.number().int().nonnegative() })),
                    ...errorResponses
                }
            }
        },
        async (request) => {
            const revokedCount = await tokenService.revokeWorkspaceTokensForUser(currentUser(request).id);
            return { data: { revokedCount } };
        }
    );

    application.delete(
        "/workspace/addon-sessions/:tokenId",
        {
            preHandler: requireUser(),
            config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
            schema: {
                tags: ["Workspace"],
                summary: "Revoke a specific active Blender add-on session for the current user.",
                security,
                params: z.object({ tokenId: uuidSchema }),
                response: {
                    200: dataEnvelope(z.object({ revokedCount: z.number().int().nonnegative() })),
                    ...errorResponses
                }
            }
        },
        async (request) => {
            const revokedCount = await tokenService.revokeWorkspaceTokensForUser(currentUser(request).id, request.params.tokenId);
            return { data: { revokedCount } };
        }
    );

    application.get(
        "/workspace/policy",
        {
            preHandler: supervisor,
            schema: {
                tags: ["Workspace"],
                summary: "Read studio default and per-department workspace upload limits and permissions.",
                security,
                response: { 200: dataEnvelope(workspacePolicyOverviewSchema), ...errorResponses }
            }
        },
        async (_request, reply) => {
            void reply.header("Cache-Control", "private, no-store");
            return { data: await workspaceService.getPolicyOverview() };
        }
    );

    application.put(
        "/workspace/policy",
        {
            preHandler: requireRole(Role.Admin),
            schema: {
                tags: ["Workspace"],
                summary: "Update studio-wide workspace upload defaults, Blender version pin, and link strictness.",
                security,
                body: updateWorkspaceStudioPolicySchema,
                response: { 200: dataEnvelope(workspaceStudioPolicySchema), ...errorResponses }
            }
        },
        async (request) => {
            return { data: await workspaceService.updateStudioPolicy(currentUser(request), request.body) };
        }
    );

    application.put(
        "/workspace/departments/:departmentId/policy",
        {
            preHandler: supervisor,
            schema: {
                tags: ["Workspace"],
                summary: "Update per-department upload limits and peer WIP read rules.",
                security,
                params: z.object({ departmentId: uuidSchema }),
                body: updateWorkspaceDepartmentPolicySchema,
                response: { 200: dataEnvelope(workspaceDepartmentPolicySchema), ...errorResponses }
            }
        },
        async (request) => {
            return {
                data: await workspaceService.updateDepartmentPolicy(currentUser(request), request.params.departmentId, request.body)
            };
        }
    );

    application.get(
        "/workspace/users/policies",
        {
            preHandler: supervisor,
            schema: {
                tags: ["Workspace"],
                summary: "List per-user workspace permission and quota overrides.",
                security,
                response: { 200: dataEnvelope(z.array(workspaceUserPolicySchema)), ...errorResponses }
            }
        },
        async (_request, reply) => {
            void reply.header("Cache-Control", "private, no-store");
            return { data: await workspaceService.listUserPolicies() };
        }
    );

    application.put(
        "/workspace/users/:userId/policy",
        {
            preHandler: supervisor,
            schema: {
                tags: ["Workspace"],
                summary: "Update per-user workspace access freeze, permissions, and quota overrides.",
                security,
                params: z.object({ userId: uuidSchema }),
                body: updateWorkspaceUserPolicySchema,
                response: { 200: dataEnvelope(workspaceUserPolicySchema), ...errorResponses }
            }
        },
        async (request) => {
            return {
                data: await workspaceService.updateUserPolicy(currentUser(request), request.params.userId, request.body)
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
                body: z.object({ paths: z.array(z.string().min(1).max(512)).min(1).max(2000) }),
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
                    files: z.array(workspaceManifestFileSchema).min(1).max(2000)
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
            config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
            schema: {
                tags: ["Workspace"],
                summary: "Complete a multipart R2 upload session.",
                security,
                body: z.object({
                    key: z.string().min(1).max(512),
                    uploadId: z.string().min(1).max(256),
                    sha256: workspaceSha256Schema,
                    parts: z.array(multipartPartSchema).min(1).max(10000)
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
            config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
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
                    files: z.array(workspaceManifestFileSchema).min(1).max(2000)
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
            config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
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
                    files: z.array(workspaceManifestFileSchema).max(2000),
                    deletedPaths: z.array(z.string().min(1).max(512)).max(2000).optional(),
                    deletedFiles: z.array(workspaceDeletedFileSchema).max(2000).optional()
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
