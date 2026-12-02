import { z } from "zod";
import { DepartmentSlug, ReviewDecision, Role } from "./Enums.js";
import { timestampSchema, uuidSchema } from "./Http.js";
import { shotSchema, userSummarySchema } from "./Resources.js";

export const workspaceDirectUploadLimitBytes = 25 * 1024 * 1024;
export const workspaceMultipartThresholdBytes = 32 * 1024 * 1024;
export const workspaceMultipartPartSizeBytes = 16 * 1024 * 1024;

export const workspaceIgnorePatterns: readonly string[] = [
    ".blend1",
    ".blend2",
    ".blend@",
    "quit.blend",
    "__pycache__",
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini"
];

export enum WorkspaceRootKind {
    Assets = "assets",
    Shots = "shots"
}

export enum WorkspaceUploadRequestStatus {
    Pending = "pending",
    Approved = "approved",
    Denied = "denied",
    Expired = "expired",
    Consumed = "consumed"
}

export const workspaceSha256Schema = z
    .string()
    .regex(/^[a-f0-9]{64}$/u, "Must be a lowercase hex SHA-256 hash")
    .meta({ id: "WorkspaceSha256" });

export const workspaceEntrySchema = z
    .object({
        path: z.string(),
        rootKind: z.enum(WorkspaceRootKind),
        departmentSlug: z.enum(DepartmentSlug).nullable(),
        shotId: uuidSchema.nullable(),
        objectSha256: workspaceSha256Schema,
        sizeBytes: z.number().int().nonnegative(),
        version: z.number().int().positive(),
        isDeleted: z.boolean(),
        updatedBy: userSummarySchema.nullable(),
        createdAt: timestampSchema,
        updatedAt: timestampSchema
    })
    .meta({ id: "WorkspaceEntry" });

export type WorkspaceEntryDto = z.infer<typeof workspaceEntrySchema>;

export const workspaceCheckpointFileSchema = z
    .object({
        path: z.string(),
        sha256: workspaceSha256Schema,
        sizeBytes: z.number().int().nonnegative(),
        version: z.number().int().positive(),
        action: z.enum(["upsert", "delete"])
    })
    .meta({ id: "WorkspaceCheckpointFile" });

export const workspaceCheckpointSchema = z
    .object({
        id: uuidSchema,
        author: userSummarySchema.nullable(),
        departmentSlug: z.enum(DepartmentSlug).nullable(),
        shotId: uuidSchema.nullable(),
        message: z.string(),
        files: z.array(workspaceCheckpointFileSchema),
        warnings: z.array(z.string()),
        createdAt: timestampSchema
    })
    .meta({ id: "WorkspaceCheckpoint" });

export type WorkspaceCheckpointDto = z.infer<typeof workspaceCheckpointSchema>;

export const workspaceManifestFileSchema = z.object({
    path: z.string().min(1).max(512),
    sha256: workspaceSha256Schema,
    sizeBytes: z.number().int().min(1),
    contentType: z.string().min(1).max(255).default("application/octet-stream")
});

export type WorkspaceManifestFileDto = z.infer<typeof workspaceManifestFileSchema>;

export const workspaceUploadRequestSchema = z
    .object({
        id: uuidSchema,
        requester: userSummarySchema.nullable(),
        departmentSlug: z.enum(DepartmentSlug),
        shotId: uuidSchema.nullable(),
        totalBytes: z.number().int().nonnegative(),
        note: z.string().nullable(),
        manifest: z.array(workspaceManifestFileSchema),
        status: z.enum(WorkspaceUploadRequestStatus),
        decidedBy: userSummarySchema.nullable(),
        decidedAt: timestampSchema.nullable(),
        decisionNote: z.string().nullable(),
        expiresAt: timestampSchema,
        createdAt: timestampSchema
    })
    .meta({ id: "WorkspaceUploadRequest" });

export type WorkspaceUploadRequestDto = z.infer<typeof workspaceUploadRequestSchema>;

export const workspaceManifestResponseSchema = z
    .object({
        actorId: uuidSchema,
        actorRole: z.enum(Role),
        directUploadLimitBytes: z.number().int().positive(),
        canBypassApproval: z.boolean(),
        entries: z.array(workspaceEntrySchema),
        checkpoints: z.array(workspaceCheckpointSchema),
        uploadRequests: z.array(workspaceUploadRequestSchema),
        activeClaims: z.array(shotSchema)
    })
    .meta({ id: "WorkspaceManifestResponse" });

export type WorkspaceManifestResponseDto = z.infer<typeof workspaceManifestResponseSchema>;

export const workspacePreparedItemSchema = z.discriminatedUnion("mode", [
    z.object({
        mode: z.literal("existing"),
        path: z.string(),
        sha256: workspaceSha256Schema,
        key: z.string(),
        alreadyExists: z.literal(true)
    }),
    z.object({
        mode: z.literal("single"),
        path: z.string(),
        sha256: workspaceSha256Schema,
        key: z.string(),
        alreadyExists: z.literal(false),
        upload: z.object({
            method: z.literal("PUT"),
            url: z.url(),
            headers: z.record(z.string(), z.string()),
            expiresAt: timestampSchema
        })
    }),
    z.object({
        mode: z.literal("multipart"),
        path: z.string(),
        sha256: workspaceSha256Schema,
        key: z.string(),
        alreadyExists: z.literal(false),
        uploadId: z.string(),
        partSizeBytes: z.number().int().positive(),
        parts: z.array(
            z.object({
                partNumber: z.number().int().positive(),
                url: z.url(),
                sizeBytes: z.number().int().positive()
            })
        ),
        expiresAt: timestampSchema
    })
]);

export const workspacePrepareResponseSchema = z
    .discriminatedUnion("status", [
        z.object({
            status: z.literal("ready"),
            totalNewBytes: z.number().int().nonnegative(),
            limitBytes: z.number().int().positive(),
            items: z.array(workspacePreparedItemSchema)
        }),
        z.object({
            status: z.literal("approval_required"),
            totalNewBytes: z.number().int().nonnegative(),
            limitBytes: z.number().int().positive(),
            departmentSlug: z.enum(DepartmentSlug),
            shotId: uuidSchema.nullable()
        })
    ])
    .meta({ id: "WorkspacePrepareResponse" });

export type WorkspacePrepareResponseDto = z.infer<typeof workspacePrepareResponseSchema>;

export const workspaceDownloadUrlItemSchema = z.object({
    path: z.string(),
    sha256: workspaceSha256Schema,
    sizeBytes: z.number().int().nonnegative(),
    url: z.url()
});

export const workspaceDownloadUrlsResponseSchema = z
    .object({
        items: z.array(workspaceDownloadUrlItemSchema)
    })
    .meta({ id: "WorkspaceDownloadUrlsResponse" });

export const workspaceUploadDecisionSchema = z.object({
    decision: z.enum([ReviewDecision.Approved, ReviewDecision.RevisionRequested]).or(z.enum(["approved", "denied"])),
    note: z.string().max(500).nullable().default(null)
});
