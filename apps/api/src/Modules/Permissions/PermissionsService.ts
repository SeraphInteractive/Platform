import {
    departmentDefinitions,
    type EffectivePermissionsDto,
    type PermissionCapabilitiesDto,
    type ProjectSummaryDto,
    type ProjectUserPermissionOverrideDto,
    type UpsertPermissionOverrideDto
} from "@platform/contracts";
import { and, asc, eq, inArray } from "drizzle-orm";
import { ErrorCode, ForbiddenError, NotFoundError, UnprocessableError } from "../../Common/Errors/ApplicationError.js";
import type { Actor } from "../../Common/Security/Principal.js";
import { ShotStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";
import type { Database } from "../../Infrastructure/Database/Database.js";
import {
    departments,
    projectUserPermissionOverrides,
    projects,
    shots,
    users,
    type ProjectRecord,
    type ProjectUserPermissionOverrideRecord
} from "../../Infrastructure/Database/Schema.js";
import type { AgreementCheck } from "../Cla/ClaService.js";

const validDepartmentSlugs = new Set<string>([...departmentDefinitions.map((d) => d.slug), "common"]);
const zeroCapabilities: PermissionCapabilitiesDto = {
    allDepartments: false,
    browseDepartment: false,
    softLockExempt: false,
    canDownload: false,
    canUpload: false,
    canManageDependencies: false,
    canCreateAssets: false,
    canManageTags: false,
    canAssignAssets: false,
    canSetReviewStatus: false,
    canDelete: false
};

function triState(inherited: boolean, overrideValue: boolean | null | undefined): boolean {
    return overrideValue ?? inherited;
}

function dedupe(values: readonly string[] | undefined): string[] {
    if (values === undefined) {
        return [];
    }
    return [...new Set(values.map((v) => v.trim()).filter((v) => v.length > 0))];
}

function baseCapabilitiesFor(role: Role): PermissionCapabilitiesDto {
    if (hasAtLeast(role, Role.Admin)) {
        return {
            allDepartments: true,
            browseDepartment: true,
            softLockExempt: true,
            canDownload: true,
            canUpload: true,
            canManageDependencies: true,
            canCreateAssets: true,
            canManageTags: true,
            canAssignAssets: true,
            canSetReviewStatus: true,
            canDelete: true
        };
    }
    if (role === Role.Supervisor) {
        return {
            allDepartments: false,
            browseDepartment: true,
            softLockExempt: true,
            canDownload: true,
            canUpload: true,
            canManageDependencies: true,
            canCreateAssets: true,
            canManageTags: true,
            canAssignAssets: true,
            canSetReviewStatus: true,
            canDelete: false
        };
    }
    if (role === Role.Contributor || role === Role.SeniorContributor) {
        return {
            ...zeroCapabilities,
            canDownload: true,
            canUpload: true
        };
    }
    return zeroCapabilities;
}

function toOverrideDto(row: ProjectUserPermissionOverrideRecord): ProjectUserPermissionOverrideDto {
    return {
        id: row.id,
        projectId: row.projectId,
        userId: row.userId,
        updatedBy: row.updatedBy,
        allDepartments: row.allDepartments,
        browseDepartment: row.browseDepartment,
        softLockExempt: row.softLockExempt,
        canDownload: row.canDownload,
        canUpload: row.canUpload,
        canManageDependencies: row.canManageDependencies,
        canCreateAssets: row.canCreateAssets,
        canManageTags: row.canManageTags,
        canAssignAssets: row.canAssignAssets,
        canSetReviewStatus: row.canSetReviewStatus,
        canDelete: row.canDelete,
        grantDepartments: [...row.grantDepartments],
        denyDepartments: [...row.denyDepartments],
        grantCollectionIds: [...row.grantCollectionIds],
        denyCollectionIds: [...row.denyCollectionIds],
        grantAssetIds: [...row.grantAssetIds],
        denyAssetIds: [...row.denyAssetIds],
        notes: row.notes,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString()
    };
}

function toProjectSummary(row: ProjectRecord): ProjectSummaryDto {
    return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString()
    };
}

function validateDepartmentSlugs(slugs: readonly string[], path: string): void {
    for (const slug of slugs) {
        if (!validDepartmentSlugs.has(slug)) {
            throw new UnprocessableError(`Unknown department slug "${slug}".`, ErrorCode.ValidationFailed, [
                { path, message: `unsupported department slug: ${slug}` }
            ]);
        }
    }
}

export class PermissionsService {
    public constructor(
        private readonly database: Database,
        private readonly agreements: AgreementCheck
    ) {}

    public async listProjects(): Promise<ProjectSummaryDto[]> {
        const rows = await this.database.select().from(projects).orderBy(asc(projects.name), asc(projects.id));
        return rows.map(toProjectSummary);
    }

    public async listOverrides(projectId: string, userId?: string): Promise<ProjectUserPermissionOverrideDto[]> {
        await this.requireProject(projectId);
        const rows = await this.database
            .select()
            .from(projectUserPermissionOverrides)
            .where(
                userId === undefined
                    ? eq(projectUserPermissionOverrides.projectId, projectId)
                    : and(eq(projectUserPermissionOverrides.projectId, projectId), eq(projectUserPermissionOverrides.userId, userId))
            )
            .orderBy(asc(projectUserPermissionOverrides.createdAt));
        return rows.map(toOverrideDto);
    }

    public async upsertOverride(
        actor: Actor,
        projectId: string,
        userId: string,
        input: UpsertPermissionOverrideDto
    ): Promise<ProjectUserPermissionOverrideDto> {
        await this.requireProject(projectId);
        const target = await this.requireUser(userId);
        if (actor.userId !== null && actor.userId === userId) {
            throw new ForbiddenError("You cannot modify your own project permission overrides.");
        }
        if (target.role === Role.SuperAdmin && actor.role !== Role.SuperAdmin) {
            throw new ForbiddenError("Only a super admin can override permissions for a super admin.");
        }

        const grantDepartments = dedupe(input.grantDepartments);
        const denyDepartments = dedupe(input.denyDepartments);
        validateDepartmentSlugs(grantDepartments, "body.grantDepartments");
        validateDepartmentSlugs(denyDepartments, "body.denyDepartments");

        const [existing] = await this.database
            .select()
            .from(projectUserPermissionOverrides)
            .where(and(eq(projectUserPermissionOverrides.projectId, projectId), eq(projectUserPermissionOverrides.userId, userId)))
            .limit(1);

        const nextValues = {
            updatedBy: actor.userId,
            allDepartments: input.allDepartments === undefined ? (existing?.allDepartments ?? null) : input.allDepartments,
            browseDepartment: input.browseDepartment === undefined ? (existing?.browseDepartment ?? null) : input.browseDepartment,
            softLockExempt: input.softLockExempt === undefined ? (existing?.softLockExempt ?? null) : input.softLockExempt,
            canDownload: input.canDownload === undefined ? (existing?.canDownload ?? null) : input.canDownload,
            canUpload: input.canUpload === undefined ? (existing?.canUpload ?? null) : input.canUpload,
            canManageDependencies:
                input.canManageDependencies === undefined ? (existing?.canManageDependencies ?? null) : input.canManageDependencies,
            canCreateAssets: input.canCreateAssets === undefined ? (existing?.canCreateAssets ?? null) : input.canCreateAssets,
            canManageTags: input.canManageTags === undefined ? (existing?.canManageTags ?? null) : input.canManageTags,
            canAssignAssets: input.canAssignAssets === undefined ? (existing?.canAssignAssets ?? null) : input.canAssignAssets,
            canSetReviewStatus: input.canSetReviewStatus === undefined ? (existing?.canSetReviewStatus ?? null) : input.canSetReviewStatus,
            canDelete: input.canDelete === undefined ? (existing?.canDelete ?? null) : input.canDelete,
            grantDepartments: input.grantDepartments === undefined ? (existing?.grantDepartments ?? []) : grantDepartments,
            denyDepartments: input.denyDepartments === undefined ? (existing?.denyDepartments ?? []) : denyDepartments,
            grantCollectionIds:
                input.grantCollectionIds === undefined ? (existing?.grantCollectionIds ?? []) : dedupe(input.grantCollectionIds),
            denyCollectionIds:
                input.denyCollectionIds === undefined ? (existing?.denyCollectionIds ?? []) : dedupe(input.denyCollectionIds),
            grantAssetIds: input.grantAssetIds === undefined ? (existing?.grantAssetIds ?? []) : dedupe(input.grantAssetIds),
            denyAssetIds: input.denyAssetIds === undefined ? (existing?.denyAssetIds ?? []) : dedupe(input.denyAssetIds),
            notes:
                input.notes === undefined
                    ? (existing?.notes ?? null)
                    : input.notes !== null && input.notes.trim().length > 0
                      ? input.notes.trim()
                      : null
        };

        const [saved] = await this.database
            .insert(projectUserPermissionOverrides)
            .values({ projectId, userId, ...nextValues })
            .onConflictDoUpdate({
                target: [projectUserPermissionOverrides.projectId, projectUserPermissionOverrides.userId],
                set: { ...nextValues, updatedAt: new Date() }
            })
            .returning();
        if (saved === undefined) {
            throw new Error("Permission override save returned no row.");
        }
        return toOverrideDto(saved);
    }

    public async deleteOverride(actor: Actor, projectId: string, userId: string): Promise<void> {
        await this.requireProject(projectId);
        const target = await this.requireUser(userId);
        if (actor.userId !== null && actor.userId === userId) {
            throw new ForbiddenError("You cannot modify your own project permission overrides.");
        }
        if (target.role === Role.SuperAdmin && actor.role !== Role.SuperAdmin) {
            throw new ForbiddenError("Only a super admin can override permissions for a super admin.");
        }
        await this.database
            .delete(projectUserPermissionOverrides)
            .where(and(eq(projectUserPermissionOverrides.projectId, projectId), eq(projectUserPermissionOverrides.userId, userId)));
    }

    public async resolveEffective(
        projectId: string,
        userId: string,
        clientDepartmentIds: readonly string[] = []
    ): Promise<EffectivePermissionsDto> {
        await this.requireProject(projectId);
        const user = await this.requireUser(userId);

        const [claSigned, deptRows, overrideRow, activeShots] = await Promise.all([
            this.agreements.hasActiveAgreement(user.id),
            this.database.select().from(departments).orderBy(asc(departments.slug)),
            this.database
                .select()
                .from(projectUserPermissionOverrides)
                .where(and(eq(projectUserPermissionOverrides.projectId, projectId), eq(projectUserPermissionOverrides.userId, user.id)))
                .limit(1)
                .then((rows) => rows[0] ?? null),
            this.database
                .select({ id: shots.id, entityId: shots.entityId })
                .from(shots)
                .where(
                    and(
                        eq(shots.projectId, projectId),
                        eq(shots.claimedBy, user.id),
                        inArray(shots.status, [ShotStatus.Claimed, ShotStatus.Submitted])
                    )
                )
        ]);

        const canAct = !user.isBlacklisted && claSigned;
        const inheritedDepartments = this.inheritedDepartmentSlugs(user.role, user.specialties, deptRows);
        const base = baseCapabilitiesFor(user.role);

        const denySet = new Set(overrideRow?.denyDepartments ?? []);
        const rawDeptUnion = new Set<string>([...inheritedDepartments, ...(overrideRow?.grantDepartments ?? [])]);
        if (clientDepartmentIds.length > 0) {
            const clientAllowedSlugs = new Set<string>(deptRows.filter((d) => clientDepartmentIds.includes(d.id)).map((d) => d.slug));
            for (const slug of [...rawDeptUnion]) {
                if (slug !== "common" && !clientAllowedSlugs.has(slug)) {
                    rawDeptUnion.delete(slug);
                }
            }
        }
        for (const denied of denySet) {
            rawDeptUnion.delete(denied);
        }

        const effectiveDepartments = canAct ? [...rawDeptUnion].sort() : [];
        const deniedDepartments = [...denySet].sort();

        const denyCollectionSet = new Set(overrideRow?.denyCollectionIds ?? []);
        const denyAssetSet = new Set(overrideRow?.denyAssetIds ?? []);
        const grantCollectionIds = canAct ? (overrideRow?.grantCollectionIds ?? []).filter((id) => !denyCollectionSet.has(id)) : [];
        const grantAssetIds = canAct ? (overrideRow?.grantAssetIds ?? []).filter((id) => !denyAssetSet.has(id)) : [];

        const resolvedCaps: PermissionCapabilitiesDto = !canAct
            ? zeroCapabilities
            : {
                  allDepartments: clientDepartmentIds.length > 0 ? false : triState(base.allDepartments, overrideRow?.allDepartments),
                  browseDepartment: triState(base.browseDepartment, overrideRow?.browseDepartment),
                  softLockExempt: triState(base.softLockExempt, overrideRow?.softLockExempt),
                  canDownload: triState(base.canDownload, overrideRow?.canDownload),
                  canUpload: triState(base.canUpload, overrideRow?.canUpload),
                  canManageDependencies: triState(base.canManageDependencies, overrideRow?.canManageDependencies),
                  canCreateAssets: triState(base.canCreateAssets, overrideRow?.canCreateAssets),
                  canManageTags: triState(base.canManageTags, overrideRow?.canManageTags),
                  canAssignAssets: triState(base.canAssignAssets, overrideRow?.canAssignAssets),
                  canSetReviewStatus: triState(base.canSetReviewStatus, overrideRow?.canSetReviewStatus),
                  canDelete: triState(base.canDelete, overrideRow?.canDelete)
              };

        return {
            projectId,
            userId: user.id,
            username: user.discordUsername,
            role: user.role,
            specialties: [...user.specialties],
            isActive: !user.isBlacklisted,
            isBlacklisted: user.isBlacklisted,
            claSigned,
            canAct,
            inheritedDepartments,
            effectiveDepartments,
            deniedDepartments,
            grantCollectionIds,
            denyCollectionIds: [...denyCollectionSet].sort(),
            grantAssetIds,
            denyAssetIds: [...denyAssetSet].sort(),
            assignedTaskIds: canAct ? activeShots.map((s) => s.id) : [],
            assignedEntityIds: canAct ? [...new Set(activeShots.map((s) => s.entityId).filter((id): id is string => id !== null))] : [],
            capabilities: resolvedCaps,
            override: overrideRow === null ? null : toOverrideDto(overrideRow)
        };
    }

    public async inheritedDepartmentsForUser(user: { readonly role: Role; readonly specialties: readonly string[] }): Promise<string[]> {
        const deptRows = await this.database.select().from(departments).orderBy(asc(departments.slug));
        return this.inheritedDepartmentSlugs(user.role, user.specialties, deptRows);
    }

    private inheritedDepartmentSlugs(
        role: Role,
        specialties: readonly string[],
        deptRows: readonly (typeof departments.$inferSelect)[]
    ): string[] {
        if (hasAtLeast(role, Role.Admin)) {
            return deptRows.map((d) => d.slug).sort();
        }
        const matched = new Set<string>();
        for (const dept of deptRows) {
            const deptSpecs =
                role === Role.Supervisor ? [...dept.supervisorSpecialties, ...dept.contributorSpecialties] : dept.contributorSpecialties;
            if (specialties.some((s) => (deptSpecs as readonly string[]).includes(s))) {
                matched.add(dept.slug);
            }
        }
        return [...matched].sort();
    }

    private async requireProject(projectId: string): Promise<void> {
        const [project] = await this.database.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
        if (project === undefined) {
            throw new NotFoundError("Project");
        }
    }

    private async requireUser(userId: string): Promise<typeof users.$inferSelect> {
        const [user] = await this.database.select().from(users).where(eq(users.id, userId)).limit(1);
        if (user === undefined) {
            throw new NotFoundError("User");
        }
        return user;
    }
}
