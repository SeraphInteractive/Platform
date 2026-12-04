import { z } from "zod";
import { DepartmentSlug, ReviewDecision, Role, SubmissionStatus } from "./Enums.js";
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

export const workspaceBlockedExtensions: readonly string[] = [
    ".exe",
    ".dll",
    ".so",
    ".dylib",
    ".bat",
    ".cmd",
    ".ps1",
    ".psm1",
    ".psd1",
    ".vbs",
    ".vbe",
    ".js",
    ".jse",
    ".mjs",
    ".cjs",
    ".wsf",
    ".wsh",
    ".msi",
    ".msix",
    ".msp",
    ".scr",
    ".com",
    ".pif",
    ".hta",
    ".cpl",
    ".jar",
    ".sh",
    ".bash",
    ".zsh",
    ".ksh",
    ".csh",
    ".appimage",
    ".dmg",
    ".pkg",
    ".deb",
    ".rpm",
    ".apk",
    ".run",
    ".lnk",
    ".url",
    ".reg",
    ".inf"
];

export function isBlockedWorkspaceExtension(rawPath: string): boolean {
    const fileName = (rawPath.replace(/\\/gu, "/").split("/").pop() ?? "")
        .trim()
        .replace(/[. ]+$/u, "")
        .toLowerCase();
    return fileName.length > 0 && workspaceBlockedExtensions.some((ext) => fileName.endsWith(ext));
}

export const addonSessionSchema = z
    .object({
        id: uuidSchema,
        createdAt: timestampSchema,
        lastUsedAt: timestampSchema.nullable(),
        expiresAt: timestampSchema
    })
    .meta({ id: "AddonSession" });

export type AddonSessionDto = z.infer<typeof addonSessionSchema>;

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
        shaVerified: z.boolean().default(true),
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
    contentType: z.string().min(1).max(255).default("application/octet-stream"),
    baseVersion: z.number().int().nonnegative().optional()
});

export type WorkspaceManifestFileDto = z.infer<typeof workspaceManifestFileSchema>;

export const workspaceDeletedFileSchema = z.object({
    path: z.string().min(1).max(512),
    baseVersion: z.number().int().positive().optional()
});

export type WorkspaceDeletedFileDto = z.infer<typeof workspaceDeletedFileSchema>;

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

export const workspaceAccessOverrideSchema = z.enum(["inherit", "allow", "deny"]).meta({ id: "WorkspaceAccessOverride" });
export type WorkspaceAccessOverride = z.infer<typeof workspaceAccessOverrideSchema>;

export const workspaceReviewFeedbackSchema = z
    .object({
        version: z.number().int(),
        status: z.enum(SubmissionStatus),
        supervisorNotes: z.string().nullable(),
        reviewerUsername: z.string().nullable(),
        reviewedAt: timestampSchema.nullable()
    })
    .meta({ id: "WorkspaceReviewFeedback" });

export type WorkspaceReviewFeedbackDto = z.infer<typeof workspaceReviewFeedbackSchema>;

export const workspaceClaimSchema = shotSchema
    .extend({
        isSubmitted: z.boolean().default(false),
        reviewFeedback: workspaceReviewFeedbackSchema.nullable().default(null)
    })
    .meta({ id: "WorkspaceClaim" });

export type WorkspaceClaimDto = z.infer<typeof workspaceClaimSchema>;

export const workspaceManifestResponseSchema = z
    .object({
        actorId: uuidSchema,
        actorRole: z.enum(Role),
        directUploadLimitBytes: z.number().int().positive(),
        hardMaxFileBytes: z.number().int().positive(),
        requiredBlenderVersion: z.string().nullable(),
        enforceLinkChecks: z.boolean(),
        canBypassApproval: z.boolean(),
        canWriteAssets: z.boolean(),
        canReadAllDepts: z.boolean(),
        isFrozen: z.boolean(),
        entries: z.array(workspaceEntrySchema),
        checkpoints: z.array(workspaceCheckpointSchema),
        uploadRequests: z.array(workspaceUploadRequestSchema),
        activeClaims: z.array(workspaceClaimSchema)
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

const workspaceLimitBytesSchema = z
    .number()
    .int()
    .min(1024 * 1024);
const blenderVersionPinSchema = z
    .string()
    .trim()
    .regex(/^\d+\.\d+(?:\.\d+)?$/u, "Must be a major.minor Blender version like 5.2 or 5.3");

export const workspaceStudioPolicySchema = z
    .object({
        directUploadLimitBytes: workspaceLimitBytesSchema,
        hardMaxFileBytes: workspaceLimitBytesSchema,
        requiredBlenderVersion: blenderVersionPinSchema.nullable(),
        enforceLinkChecks: z.boolean(),
        updatedAt: timestampSchema
    })
    .meta({ id: "WorkspaceStudioPolicy" });

export type WorkspaceStudioPolicyDto = z.infer<typeof workspaceStudioPolicySchema>;

export const updateWorkspaceStudioPolicySchema = z
    .object({
        directUploadLimitBytes: workspaceLimitBytesSchema.optional(),
        hardMaxFileBytes: workspaceLimitBytesSchema.optional(),
        requiredBlenderVersion: blenderVersionPinSchema.nullable().optional(),
        enforceLinkChecks: z.boolean().optional()
    })
    .refine((value) => Object.keys(value).length > 0, "at least one policy field is required");

export const workspaceDepartmentPolicySchema = z
    .object({
        departmentId: uuidSchema,
        slug: z.enum(DepartmentSlug),
        name: z.string(),
        directUploadLimitBytes: workspaceLimitBytesSchema.nullable(),
        hardMaxFileBytes: workspaceLimitBytesSchema.nullable(),
        effectiveDirectUploadLimitBytes: workspaceLimitBytesSchema,
        effectiveHardMaxFileBytes: workspaceLimitBytesSchema,
        contributorsCanReadPeerWip: z.boolean(),
        updatedAt: timestampSchema
    })
    .meta({ id: "WorkspaceDepartmentPolicy" });

export type WorkspaceDepartmentPolicyDto = z.infer<typeof workspaceDepartmentPolicySchema>;

export const updateWorkspaceDepartmentPolicySchema = z
    .object({
        directUploadLimitBytes: workspaceLimitBytesSchema.nullable().optional(),
        hardMaxFileBytes: workspaceLimitBytesSchema.nullable().optional(),
        contributorsCanReadPeerWip: z.boolean().optional()
    })
    .refine((value) => Object.keys(value).length > 0, "at least one policy field is required");

export const workspaceUserPolicySchema = z
    .object({
        userId: uuidSchema,
        isFrozen: z.boolean(),
        writeAssetsAccess: workspaceAccessOverrideSchema,
        bypassApprovalAccess: workspaceAccessOverrideSchema,
        readAllDeptsAccess: workspaceAccessOverrideSchema,
        directUploadLimitBytes: workspaceLimitBytesSchema.nullable(),
        hardMaxFileBytes: workspaceLimitBytesSchema.nullable(),
        updatedAt: timestampSchema
    })
    .meta({ id: "WorkspaceUserPolicy" });

export type WorkspaceUserPolicyDto = z.infer<typeof workspaceUserPolicySchema>;

export const updateWorkspaceUserPolicySchema = z
    .object({
        isFrozen: z.boolean().optional(),
        writeAssetsAccess: workspaceAccessOverrideSchema.optional(),
        bypassApprovalAccess: workspaceAccessOverrideSchema.optional(),
        readAllDeptsAccess: workspaceAccessOverrideSchema.optional(),
        directUploadLimitBytes: workspaceLimitBytesSchema.nullable().optional(),
        hardMaxFileBytes: workspaceLimitBytesSchema.nullable().optional()
    })
    .refine((value) => Object.keys(value).length > 0, "at least one override field is required");

export const workspacePolicyOverviewSchema = z
    .object({
        serverHardMaxBytes: workspaceLimitBytesSchema,
        pendingUploadRequestCount: z.number().int().nonnegative(),
        studio: workspaceStudioPolicySchema,
        departments: z.array(workspaceDepartmentPolicySchema)
    })
    .meta({ id: "WorkspacePolicyOverview" });

export type WorkspacePolicyOverviewDto = z.infer<typeof workspacePolicyOverviewSchema>;
