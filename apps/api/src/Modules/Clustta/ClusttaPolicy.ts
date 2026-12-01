import {
    adminSpecialties,
    departmentDefinitions,
    DepartmentSlug,
    type ClusttaCapabilitiesDto,
    type ClusttaEffectivePermissionsDto,
    type ClusttaPermissionOverrideDto
} from "@platform/contracts";
import { hasAtLeast, Role, type Specialty } from "../../Domain/Roles.js";
import type { ClusttaPermissionRecord, UserRecord } from "../../Infrastructure/Database/Schema.js";

export interface BridgeRoleCapabilities {
    readonly view_collection: boolean;
    readonly create_collection: boolean;
    readonly update_collection: boolean;
    readonly delete_collection: boolean;
    readonly view_asset: boolean;
    readonly create_asset: boolean;
    readonly update_asset: boolean;
    readonly delete_asset: boolean;
    readonly view_checkpoint: boolean;
    readonly create_checkpoint: boolean;
    readonly delete_checkpoint: boolean;
    readonly pull_chunk: boolean;
    readonly assign_asset: boolean;
    readonly unassign_asset: boolean;
    readonly change_status: boolean;
    readonly set_done_asset: boolean;
    readonly set_retake_asset: boolean;
    readonly view_done_asset: boolean;
    readonly manage_dependencies: boolean;
    readonly manage_share_links: boolean;
    readonly manage_tags: boolean;
}

const allDepartmentSlugs = Object.values(DepartmentSlug);

export function resolveDepartmentsFromSpecialties(specialties: readonly Specialty[]): DepartmentSlug[] {
    const matched = new Set<DepartmentSlug>();
    for (const def of departmentDefinitions) {
        const hasDeptSpecialty = specialties.some((s) => def.supervisorSpecialties.includes(s) || def.contributorSpecialties.includes(s));
        if (hasDeptSpecialty) {
            matched.add(def.slug);
        }
    }
    return [...matched];
}

const disabledPermissions: ClusttaEffectivePermissionsDto = {
    enabled: false,
    studioRole: "artist",
    allDepartments: false,
    departments: [],
    browseDepartment: false,
    softLockExempt: false,
    capabilities: {
        canDownload: false,
        canUpload: false,
        canCreateAssets: false,
        canManageDependencies: false,
        canDelete: false,
        canSetReviewStatus: false,
        canManageTags: false
    }
};

export function resolveDefaultClusttaPermissions(
    role: Role,
    specialties: readonly Specialty[],
    isBlacklisted: boolean
): ClusttaEffectivePermissionsDto {
    if (isBlacklisted) {
        return { ...disabledPermissions, capabilities: { ...disabledPermissions.capabilities }, departments: [] };
    }

    const isDirector = hasAtLeast(role, Role.Admin) || specialties.some((s) => adminSpecialties.includes(s));
    const isSupervisor = hasAtLeast(role, Role.Supervisor);
    const enabled = hasAtLeast(role, Role.Contributor) || isDirector;

    const capabilities: ClusttaCapabilitiesDto = isDirector
        ? {
              canDownload: true,
              canUpload: true,
              canCreateAssets: true,
              canManageDependencies: true,
              canDelete: true,
              canSetReviewStatus: true,
              canManageTags: true
          }
        : isSupervisor
          ? {
                canDownload: true,
                canUpload: true,
                canCreateAssets: true,
                canManageDependencies: true,
                canDelete: false,
                canSetReviewStatus: true,
                canManageTags: true
            }
          : {
                canDownload: enabled,
                canUpload: enabled,
                canCreateAssets: false,
                canManageDependencies: false,
                canDelete: false,
                canSetReviewStatus: false,
                canManageTags: false
            };

    return {
        enabled,
        studioRole: isDirector ? "admin" : "artist",
        allDepartments: isDirector,
        departments: isDirector ? [...allDepartmentSlugs] : resolveDepartmentsFromSpecialties(specialties),
        browseDepartment: isDirector || isSupervisor,
        softLockExempt: isDirector || isSupervisor,
        capabilities
    };
}

export function mergeClusttaPermissions(
    defaults: ClusttaEffectivePermissionsDto,
    override: Pick<
        ClusttaPermissionRecord,
        "enabled" | "allDepartments" | "departments" | "browseDepartment" | "softLockExempt" | "capabilities"
    > | null,
    isBlacklisted: boolean
): ClusttaEffectivePermissionsDto {
    if (isBlacklisted) {
        return { ...disabledPermissions, capabilities: { ...disabledPermissions.capabilities }, departments: [] };
    }

    if (override === null) {
        return defaults;
    }

    const allDepartments = override.allDepartments ?? defaults.allDepartments;
    const departments = allDepartments
        ? [...allDepartmentSlugs]
        : override.departments !== null
          ? [...new Set(override.departments)]
          : defaults.departments;
    const baseCapabilities: ClusttaCapabilitiesDto =
        override.enabled && !defaults.enabled
            ? {
                  ...defaults.capabilities,
                  canDownload: true,
                  canUpload: true
              }
            : defaults.capabilities;
    const capabilities: ClusttaCapabilitiesDto = {
        ...baseCapabilities,
        ...(override.capabilities ?? {})
    };
    const enabled = override.enabled;

    return {
        enabled,
        // only keep server-level admin bypass when both full-dept scope and delete/QA powers are active
        studioRole: allDepartments && capabilities.canDelete && capabilities.canSetReviewStatus ? "admin" : "artist",
        allDepartments,
        departments,
        browseDepartment: override.browseDepartment ?? defaults.browseDepartment,
        softLockExempt: override.softLockExempt ?? defaults.softLockExempt,
        capabilities
    };
}

export function resolveEffectiveClusttaPermissions(
    user: Pick<UserRecord, "role" | "specialties" | "isBlacklisted">,
    override: ClusttaPermissionRecord | null
): { defaults: ClusttaEffectivePermissionsDto; overrides: ClusttaPermissionOverrideDto | null; effective: ClusttaEffectivePermissionsDto } {
    const defaults = resolveDefaultClusttaPermissions(user.role, user.specialties, user.isBlacklisted);
    const effective = mergeClusttaPermissions(defaults, override, user.isBlacklisted);
    const overrides: ClusttaPermissionOverrideDto | null =
        override === null
            ? null
            : {
                  enabled: override.enabled,
                  allDepartments: override.allDepartments,
                  departments: override.departments,
                  browseDepartment: override.browseDepartment,
                  softLockExempt: override.softLockExempt,
                  capabilities: override.capabilities
              };
    return { defaults, overrides, effective };
}

export function toBridgeRoleCapabilities(effective: ClusttaEffectivePermissionsDto): BridgeRoleCapabilities {
    const c = effective.capabilities;
    const on = effective.enabled;
    return {
        view_collection: on,
        create_collection: on && c.canCreateAssets,
        update_collection: on && c.canCreateAssets,
        delete_collection: on && c.canDelete,
        view_asset: on,
        create_asset: on && c.canCreateAssets,
        update_asset: on && c.canCreateAssets,
        delete_asset: on && c.canDelete,
        view_checkpoint: on,
        create_checkpoint: on && c.canUpload,
        delete_checkpoint: on && c.canDelete,
        pull_chunk: on && c.canDownload,
        assign_asset: on && c.canSetReviewStatus,
        unassign_asset: on && c.canSetReviewStatus,
        // contributors can move own task between WIP and WFA, while Done/Retake stays gated on QA permission
        change_status: on && (c.canUpload || c.canSetReviewStatus),
        set_done_asset: on && c.canSetReviewStatus,
        set_retake_asset: on && c.canSetReviewStatus,
        view_done_asset: on,
        manage_dependencies: on && c.canManageDependencies,
        manage_share_links: on && effective.studioRole === "admin",
        manage_tags: on && c.canManageTags
    };
}
