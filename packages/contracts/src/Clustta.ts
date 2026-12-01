import { z } from "zod";
import { DepartmentSlug, Role, Specialty } from "./Enums.js";
import { timestampSchema, uuidSchema } from "./Http.js";

export const clusttaCapabilitiesSchema = z
    .object({
        canDownload: z.boolean(),
        canUpload: z.boolean(),
        canCreateAssets: z.boolean(),
        canManageDependencies: z.boolean(),
        canDelete: z.boolean(),
        canSetReviewStatus: z.boolean(),
        canManageTags: z.boolean()
    })
    .meta({ id: "ClusttaCapabilities" });

export type ClusttaCapabilitiesDto = z.infer<typeof clusttaCapabilitiesSchema>;

export const clusttaPermissionOverrideSchema = z
    .object({
        enabled: z.boolean().default(true),
        allDepartments: z.boolean().nullable().default(null),
        departments: z.array(z.enum(DepartmentSlug)).nullable().default(null),
        browseDepartment: z.boolean().nullable().default(null),
        softLockExempt: z.boolean().nullable().default(null),
        capabilities: clusttaCapabilitiesSchema.partial().nullable().default(null)
    })
    .meta({ id: "ClusttaPermissionOverride" });

export type ClusttaPermissionOverrideDto = z.infer<typeof clusttaPermissionOverrideSchema>;

export const clusttaEffectivePermissionsSchema = z
    .object({
        enabled: z.boolean(),
        studioRole: z.enum(["admin", "artist"]),
        allDepartments: z.boolean(),
        departments: z.array(z.enum(DepartmentSlug)),
        browseDepartment: z.boolean(),
        softLockExempt: z.boolean(),
        capabilities: clusttaCapabilitiesSchema
    })
    .meta({ id: "ClusttaEffectivePermissions" });

export type ClusttaEffectivePermissionsDto = z.infer<typeof clusttaEffectivePermissionsSchema>;

export const clusttaPermissionsViewSchema = z
    .object({
        userId: uuidSchema,
        defaults: clusttaEffectivePermissionsSchema,
        overrides: clusttaPermissionOverrideSchema.nullable(),
        effective: clusttaEffectivePermissionsSchema,
        updatedAt: timestampSchema.nullable()
    })
    .meta({ id: "ClusttaPermissionsView" });

export type ClusttaPermissionsViewDto = z.infer<typeof clusttaPermissionsViewSchema>;

export const clusttaConnectResponseSchema = z
    .object({
        studioUrl: z.url(),
        projectName: z.string(),
        username: z.string(),
        email: z.string(),
        connectKey: z.string(),
        stairwayToken: z.string().optional(),
        expiresAt: timestampSchema,
        effective: clusttaEffectivePermissionsSchema
    })
    .meta({ id: "ClusttaConnectResponse" });

export type ClusttaConnectResponseDto = z.infer<typeof clusttaConnectResponseSchema>;

export const clusttaRosterCategorySchema = z.enum(["leadership", "supervisors", "senior_contributors", "contributors", "custom_overrides"]);

export type ClusttaRosterCategory = z.infer<typeof clusttaRosterCategorySchema>;

export const clusttaRosterMemberSchema = z
    .object({
        id: uuidSchema,
        discordId: z.string(),
        username: z.string(),
        clusttaUsername: z.string(),
        avatarUrl: z.string().nullable(),
        role: z.enum(Role),
        specialties: z.array(z.enum(Specialty)),
        category: clusttaRosterCategorySchema,
        hasOverride: z.boolean(),
        defaults: clusttaEffectivePermissionsSchema,
        overrides: clusttaPermissionOverrideSchema.nullable(),
        effective: clusttaEffectivePermissionsSchema,
        canEditRole: z.boolean(),
        canEditOverrides: z.boolean()
    })
    .meta({ id: "ClusttaRosterMember" });

export type ClusttaRosterMemberDto = z.infer<typeof clusttaRosterMemberSchema>;

export const clusttaRosterCandidateSchema = z
    .object({
        id: uuidSchema,
        discordId: z.string(),
        username: z.string(),
        avatarUrl: z.string().nullable(),
        role: z.enum(Role),
        specialties: z.array(z.enum(Specialty)),
        canEditRole: z.boolean(),
        canEditOverrides: z.boolean()
    })
    .meta({ id: "ClusttaRosterCandidate" });

export type ClusttaRosterCandidateDto = z.infer<typeof clusttaRosterCandidateSchema>;

export const clusttaRosterResponseSchema = z
    .object({
        actorId: uuidSchema,
        actorRole: z.enum(Role),
        canManageRoles: z.boolean(),
        canEditOverrides: z.boolean(),
        grantableRoles: z.array(z.enum(Role)),
        members: z.array(clusttaRosterMemberSchema),
        candidates: z.array(clusttaRosterCandidateSchema)
    })
    .meta({ id: "ClusttaRosterResponse" });

export type ClusttaRosterResponseDto = z.infer<typeof clusttaRosterResponseSchema>;
