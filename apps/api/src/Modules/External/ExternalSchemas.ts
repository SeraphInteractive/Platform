import { z } from "zod";
import { DifficultyTier, ShotType, TaskStatus } from "../../Domain/Enums.js";

export const taskStatusSchema = z.enum(TaskStatus);
export const difficultySchema = z.enum(DifficultyTier);
export const taskTypeIdSchema = z.enum(ShotType);

export const pageInfoSchema = z.object({ limit: z.number().int(), hasMore: z.boolean(), nextCursor: z.string().nullable() });

export const userSummarySchema = z.object({ id: z.uuid(), username: z.string(), avatarUrl: z.string().nullable() });

export const onBehalfOfSchema = z.strictObject({
    externalId: z.string().min(1).max(128),
    displayName: z
        .string()
        .min(1)
        .max(80)
        .regex(/^[^\p{Cc}]+$/u, "must not contain control characters")
});

export const actorSchema = z.object({
    type: z.enum(["user", "integration"]),
    id: z.uuid().nullable(),
    displayName: z.string(),
    onBehalfOf: onBehalfOfSchema.nullable()
});

export const signedFileSchema = z.object({ url: z.string(), expiresAt: z.string() });

export const previewSchema = z.object({
    id: z.uuid(),
    taskId: z.uuid(),
    kind: z.enum(["image", "video", "document"]),
    fileName: z.string(),
    contentType: z.string(),
    sizeBytes: z.number().int(),
    sha256: z.string().nullable(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    durationSeconds: z.number().nullable(),
    url: z.string(),
    thumbnailUrl: z.string().nullable(),
    expiresAt: z.string(),
    uploadedBy: actorSchema,
    commentId: z.uuid().nullable(),
    createdAt: z.string()
});

export const entitySummarySchema = z.object({
    id: z.uuid(),
    type: z.string(),
    name: z.string()
});

export const taskActionSchema = z.enum(["claim", "assign", "release", "submit", "approve", "request-revision"]);
export type TaskAction = z.infer<typeof taskActionSchema>;

export const taskSchema = z.object({
    id: z.uuid(),
    key: z.string(),
    projectId: z.uuid(),
    sceneId: z.uuid().nullable(),
    sceneNumber: z.number().int().nullable(),
    entityId: z.uuid().nullable(),
    entity: entitySummarySchema.nullable(),
    title: z.string(),
    description: z.string().nullable(),
    taskType: taskTypeIdSchema,
    departmentId: z.uuid().nullable(),
    status: taskStatusSchema,
    difficulty: difficultySchema,
    assignee: userSummarySchema.nullable(),
    claimedAt: z.string().nullable(),
    deadlineAt: z.string().nullable(),
    seniorLockedUntil: z.string().nullable(),
    referenceImages: z.array(signedFileSchema),
    starterFileName: z.string().nullable(),
    starterFileUrl: z.string().nullable(),
    latestReviewNote: z.string().nullable(),
    previewCount: z.number().int(),
    latestPreview: previewSchema.nullable(),
    commentCount: z.number().int(),
    allowedTransitions: z.array(taskStatusSchema),
    allowedActions: z.array(taskActionSchema),
    version: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
    deletedAt: z.string().nullable()
});

/** What `include=deleted` returns for a task that no longer exists. */
export const taskTombstoneSchema = z.object({
    id: z.uuid(),
    key: z.string(),
    projectId: z.uuid().nullable(),
    departmentId: z.uuid().nullable(),
    deletedAt: z.string()
});

export const commentSchema = z.object({
    id: z.uuid(),
    taskId: z.uuid(),
    author: actorSchema,
    body: z.string(),
    attachments: z.array(previewSchema),
    source: z.enum(["stairway", "external"]),
    createdAt: z.string()
});

export const uploadSchema = z.object({
    id: z.uuid(),
    status: z.enum(["pending", "processing", "ready", "rejected", "expired"]),
    fileName: z.string(),
    contentType: z.string(),
    sizeBytes: z.number().int(),
    rejectionReason: z.string().nullable(),
    upload: z
        .object({ method: z.literal("PUT"), url: z.string(), headers: z.record(z.string(), z.string()), expiresAt: z.string() })
        .nullable(),
    expiresAt: z.string(),
    createdAt: z.string()
});

export const webhookEventSchema = z.enum([
    "task.status_changed",
    "task.assigned",
    "comment.created",
    "preview.attached",
    "task.updated",
    "entity.updated"
]);

export const webhookSchema = z.object({
    id: z.uuid(),
    url: z.string(),
    events: z.array(webhookEventSchema),
    isActive: z.boolean(),
    consecutiveFailures: z.number().int(),
    disabledAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    secret: z.string().optional()
});

export const webhookDeliverySchema = z.object({
    id: z.uuid(),
    eventId: z.uuid(),
    eventType: z.string(),
    status: z.enum(["pending", "delivered", "failed"]),
    attempts: z.number().int(),
    nextAttemptAt: z.string().nullable(),
    lastError: z.string().nullable(),
    createdAt: z.string(),
    deliveredAt: z.string().nullable()
});

export const projectCountsSchema = z.object({
    available: z.number().int(),
    claimed: z.number().int(),
    retake: z.number().int(),
    submitted: z.number().int(),
    approved: z.number().int()
});

export const projectSchema = z.object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    taskCounts: projectCountsSchema,
    createdAt: z.string(),
    updatedAt: z.string()
});

export const sceneSchema = z.object({
    id: z.uuid(),
    projectId: z.uuid(),
    number: z.number().int(),
    title: z.string().nullable(),
    description: z.string().nullable(),
    sortOrder: z.number().int(),
    taskCounts: projectCountsSchema,
    createdAt: z.string(),
    updatedAt: z.string()
});

export const taskTypeEntitySchema = z.enum(["shot", "asset", "sequence"]);

export const taskTypeSchema = z.object({
    id: taskTypeIdSchema,
    name: z.string(),
    departmentId: z.uuid().nullable(),
    forEntity: taskTypeEntitySchema,
    grabBoxEnabled: z.boolean()
});

export const entityTypeSchema = z.object({
    id: z.string(),
    name: z.string(),
    allowedParents: z.array(z.string())
});

export const entitySchema = z.object({
    id: z.uuid(),
    projectId: z.uuid(),
    type: z.string(),
    name: z.string(),
    parentId: z.uuid().nullable(),
    parent: entitySummarySchema.nullable().optional(),
    description: z.string().nullable(),
    data: z.record(z.string(), z.unknown()),
    taskCount: z.number().int(),
    taskCounts: projectCountsSchema,
    version: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
    deletedAt: z.string().nullable()
});

export const entityTombstoneSchema = z.object({
    id: z.uuid(),
    projectId: z.uuid().nullable(),
    type: z.string().nullable(),
    name: z.string(),
    deletedAt: z.string()
});

export const statusSchema = z.object({
    id: taskStatusSchema,
    name: z.string(),
    description: z.string(),
    terminal: z.boolean(),
    transitions: z.array(z.object({ to: taskStatusSchema, requiredScopes: z.array(z.string()), noteRequired: z.boolean() }))
});

export const departmentSchema = z.object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    taskTypes: z.array(taskTypeIdSchema)
});

export const difficultyTierSchema = z.object({
    id: difficultySchema,
    name: z.string(),
    deadlineDays: z.number().int(),
    seniorPriority: z.boolean()
});

/** Plain text: no control characters other than newline and tab. */
export const plainTextSchema = (maximum: number): z.ZodString =>
    z
        .string()
        .min(1)
        .max(maximum)
        .refine((value) => !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value), "must not contain control characters");

export const idempotencyKeyHeaderSchema = z.object({ "idempotency-key": z.string().max(64).optional() });
