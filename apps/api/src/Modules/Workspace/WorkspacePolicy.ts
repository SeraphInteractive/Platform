import {
    DepartmentSlug,
    departmentDefinitions,
    isBlockedWorkspaceExtension,
    type ShotType,
    shotTypeToDepartment,
    type WorkspaceAccessOverride,
    WorkspaceRootKind
} from "@platform/contracts";
import path from "node:path";
import { ErrorCode, ForbiddenError, UnprocessableError } from "../../Common/Errors/ApplicationError.js";
import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import { ShotStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role, Specialty } from "../../Domain/Roles.js";

export interface EffectiveWorkspacePolicy {
    readonly isFrozen: boolean;
    readonly canWriteAssets: boolean;
    readonly canBypassApproval: boolean;
    readonly canReadAllDepts: boolean;
    readonly directUploadLimitBytes: number;
    readonly hardMaxFileBytes: number;
    readonly writeAssetsOverride: WorkspaceAccessOverride;
    readonly readablePeerWipDepts: ReadonlySet<DepartmentSlug>;
}

const ignoredNames = new Set([
    "quit.blend",
    "__pycache__",
    ".ds_store",
    "thumbs.db",
    "desktop.ini",
    ".git",
    ".stairway-index.json",
    ".stairway-trash"
]);

const ignoredSuffixes = [".blend1", ".blend2", ".blend@", ".tmp", ".bak", ".swp"];
const departmentSlugSet = new Set<string>(Object.values(DepartmentSlug));

export interface WorkspaceShotContext {
    readonly id: string;
    readonly shotCode: string;
    readonly shotType: ShotType;
    readonly departmentSlug: DepartmentSlug | null;
    readonly status: ShotStatus;
    readonly claimedBy: string | null;
}

export interface ClassifiedWorkspacePath {
    readonly path: string;
    readonly rootKind: WorkspaceRootKind;
    readonly departmentSlug: DepartmentSlug | null;
    readonly shot: WorkspaceShotContext | null;
}

export function isIgnoredWorkspacePath(rawPath: string): boolean {
    const parts = rawPath.split("/").filter((part) => part.length > 0);
    for (const part of parts) {
        const lower = part.toLowerCase();
        if (ignoredNames.has(lower) || lower.startsWith(".stairway")) {
            return true;
        }
    }
    const tail = parts.at(-1)?.toLowerCase() ?? "";
    return ignoredSuffixes.some((suffix) => tail.endsWith(suffix));
}

export function normalizeWorkspacePath(rawPath: string): string {
    const unified = rawPath.replace(/\\/gu, "/").trim().replace(/^\/+/u, "");
    const normalized = path.posix.normalize(unified);
    if (normalized.length === 0 || normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.includes("\0")) {
        throw new UnprocessableError(`Invalid workspace path: ${rawPath}`, ErrorCode.ValidationFailed);
    }
    if (isIgnoredWorkspacePath(normalized)) {
        throw new UnprocessableError(`Ignored file type is not allowed in workspace sync: ${normalized}`, ErrorCode.ValidationFailed);
    }
    if (isBlockedWorkspaceExtension(normalized)) {
        throw new UnprocessableError(
            `Blocked executable or unsafe file type is not allowed in workspace sync: ${normalized}`,
            ErrorCode.ValidationFailed
        );
    }
    return normalized;
}

export function classifyWorkspacePath(rawPath: string, shotsByCode: ReadonlyMap<string, WorkspaceShotContext>): ClassifiedWorkspacePath {
    const clean = normalizeWorkspacePath(rawPath);
    const parts = clean.split("/");

    if (parts[0] === "Assets") {
        if (parts.length < 2) {
            throw new UnprocessableError(`Workspace file must sit inside Assets/<path>: ${clean}`, ErrorCode.ValidationFailed);
        }
        return {
            path: clean,
            rootKind: WorkspaceRootKind.Assets,
            departmentSlug: null,
            shot: null
        };
    }

    if (parts[0] === "Shots") {
        if (parts.length < 4 || !departmentSlugSet.has(parts[1] ?? "")) {
            throw new UnprocessableError(
                `Shot file must sit inside Shots/<department>/<shotCode>/<file>: ${clean}`,
                ErrorCode.ValidationFailed
            );
        }
        const departmentSlug = parts[1] as DepartmentSlug;
        const shotFolder = parts[2] ?? "";
        const shot = shotsByCode.get(shotFolder.toLowerCase()) ?? null;
        return {
            path: clean,
            rootKind: WorkspaceRootKind.Shots,
            departmentSlug,
            shot
        };
    }

    throw new UnprocessableError(`Workspace path must live under Assets/ or Shots/: ${clean}`, ErrorCode.ValidationFailed);
}

export function supervisedDepartmentSlugsOf(user: Pick<AuthenticatedUser, "role" | "specialties">): Set<DepartmentSlug> {
    if (hasAtLeast(user.role, Role.Admin)) {
        return new Set(Object.values(DepartmentSlug));
    }
    const owned = new Set<DepartmentSlug>();
    if (!hasAtLeast(user.role, Role.Supervisor)) {
        return owned;
    }
    for (const def of departmentDefinitions) {
        if (def.supervisorSpecialties.some((spec) => user.specialties.includes(spec))) {
            owned.add(def.slug);
        }
    }
    return owned;
}

export function isActiveShotClaimer(shot: WorkspaceShotContext | null, userId: string): boolean {
    if (shot === null || shot.claimedBy !== userId) {
        return false;
    }
    return shot.status === ShotStatus.Claimed || shot.status === ShotStatus.Submitted;
}

const assetsWriterSpecialties = new Set<Specialty>([Specialty.Modeler3d, Specialty.Rigger, Specialty.SurfaceTextureArtist]);

const specialtyToDepartmentSlug: Readonly<Partial<Record<Specialty, DepartmentSlug>>> = {
    [Specialty.ConceptArtist]: DepartmentSlug.ArtAndWriting,
    [Specialty.Screenwriter]: DepartmentSlug.ArtAndWriting,
    [Specialty.Modeler3d]: DepartmentSlug.Assets,
    [Specialty.Rigger]: DepartmentSlug.Assets,
    [Specialty.SurfaceTextureArtist]: DepartmentSlug.Assets,
    [Specialty.Animator]: DepartmentSlug.Animation,
    [Specialty.LayoutArtist]: DepartmentSlug.Animation,
    [Specialty.LightingArtist]: DepartmentSlug.LightingAndVfx,
    [Specialty.VfxArtist]: DepartmentSlug.LightingAndVfx,
    [Specialty.VideoEditor]: DepartmentSlug.PostProduction,
    [Specialty.SoundDesigner]: DepartmentSlug.PostProduction,
    [Specialty.VoiceActor]: DepartmentSlug.PostProduction
};

export function contributorDepartmentSlugsOf(specialties: readonly Specialty[]): Set<DepartmentSlug> {
    const owned = new Set<DepartmentSlug>();
    for (const spec of specialties) {
        const dept = specialtyToDepartmentSlug[spec];
        if (dept !== undefined) {
            owned.add(dept);
        }
    }
    return owned;
}

export function resolveEffectiveWorkspacePolicy(
    user: Pick<AuthenticatedUser, "role" | "specialties">,
    options: {
        readonly serverHardMaxBytes: number;
        readonly studioDirectLimitBytes: number;
        readonly studioHardMaxBytes: number;
        readonly deptDirectLimitBytes?: number | null;
        readonly deptHardMaxBytes?: number | null;
        readonly readablePeerWipDepts?: ReadonlySet<DepartmentSlug>;
        readonly userPolicy?: {
            readonly isFrozen: boolean;
            readonly writeAssetsAccess: WorkspaceAccessOverride;
            readonly bypassApprovalAccess: WorkspaceAccessOverride;
            readonly readAllDeptsAccess: WorkspaceAccessOverride;
            readonly directUploadLimitBytes: number | null;
            readonly hardMaxFileBytes: number | null;
        } | null;
    }
): EffectiveWorkspacePolicy {
    const up = options.userPolicy ?? null;
    const isSuperAdmin = hasAtLeast(user.role, Role.SuperAdmin);
    const isSupervisor = hasAtLeast(user.role, Role.Supervisor);
    const defaultAssetsWriter =
        isSupervisor ||
        (hasAtLeast(user.role, Role.SeniorContributor) && user.specialties.some((spec) => assetsWriterSpecialties.has(spec)));

    const canWriteAssets =
        isSuperAdmin || up?.writeAssetsAccess === "allow" ? true : up?.writeAssetsAccess === "deny" ? false : defaultAssetsWriter;

    const canBypassApproval =
        isSuperAdmin || up?.bypassApprovalAccess === "allow" ? true : up?.bypassApprovalAccess === "deny" ? false : isSupervisor;

    const canReadAllDepts =
        isSuperAdmin || up?.readAllDeptsAccess === "allow" ? true : up?.readAllDeptsAccess === "deny" ? false : isSupervisor;

    const minBytes = 1024 * 1024;
    const cap = Math.max(minBytes, options.serverHardMaxBytes);
    const rawHard = up?.hardMaxFileBytes ?? options.deptHardMaxBytes ?? options.studioHardMaxBytes;
    const rawDirect = up?.directUploadLimitBytes ?? options.deptDirectLimitBytes ?? options.studioDirectLimitBytes;

    return {
        isFrozen: isSuperAdmin ? false : (up?.isFrozen ?? false),
        canWriteAssets,
        canBypassApproval,
        canReadAllDepts,
        directUploadLimitBytes: Math.max(minBytes, Math.min(cap, rawDirect)),
        hardMaxFileBytes: Math.max(minBytes, Math.min(cap, rawHard)),
        writeAssetsOverride: isSuperAdmin ? "inherit" : (up?.writeAssetsAccess ?? "inherit"),
        readablePeerWipDepts: options.readablePeerWipDepts ?? new Set()
    };
}

export function canReadWorkspaceEntry(
    user: AuthenticatedUser,
    entry: { readonly rootKind: WorkspaceRootKind; readonly departmentSlug: DepartmentSlug | null; readonly shotId: string | null },
    shotsById: ReadonlyMap<string, Pick<WorkspaceShotContext, "claimedBy" | "status">>,
    policy?: Pick<EffectiveWorkspacePolicy, "canReadAllDepts" | "readablePeerWipDepts">
): boolean {
    if (policy ? policy.canReadAllDepts : hasAtLeast(user.role, Role.Supervisor)) {
        return true;
    }
    if (entry.rootKind === WorkspaceRootKind.Assets) {
        return true;
    }
    if (entry.shotId !== null) {
        const shot = shotsById.get(entry.shotId);
        if (shot !== undefined && (shot.claimedBy === user.id || shot.status === ShotStatus.Approved)) {
            return true;
        }
    }
    if (entry.departmentSlug !== null) {
        if (policy?.readablePeerWipDepts.has(entry.departmentSlug)) {
            return true;
        }
        if (hasAtLeast(user.role, Role.Supervisor) && supervisedDepartmentSlugsOf(user).has(entry.departmentSlug)) {
            return true;
        }
        if (hasAtLeast(user.role, Role.SeniorContributor) && contributorDepartmentSlugsOf(user.specialties).has(entry.departmentSlug)) {
            return true;
        }
    }
    return false;
}

export function assertCanReadWorkspace(user: AuthenticatedUser, isFrozen = false): void {
    if (user.isBlacklisted) {
        throw new ForbiddenError("Your account cannot access studio workspace files.");
    }
    if (isFrozen) {
        throw new ForbiddenError("Your workspace sync access is currently frozen by studio staff.");
    }
    if (!hasAtLeast(user.role, Role.Contributor)) {
        throw new ForbiddenError("Contributor role approval is required to access the studio workspace.");
    }
}

export function assertCanWriteClassifiedPath(
    user: AuthenticatedUser,
    classified: ClassifiedWorkspacePath,
    hasActiveAssetsClaim: boolean,
    policy?: Pick<EffectiveWorkspacePolicy, "isFrozen" | "canWriteAssets" | "writeAssetsOverride">
): void {
    assertCanReadWorkspace(user, policy?.isFrozen ?? false);
    if (hasAtLeast(user.role, Role.Admin)) {
        if (classified.rootKind === WorkspaceRootKind.Assets && policy?.writeAssetsOverride === "deny") {
            throw new ForbiddenError("Your Assets/ write access has been restricted.");
        }
        return;
    }

    if (classified.rootKind === WorkspaceRootKind.Assets) {
        if (policy !== undefined) {
            if (policy.writeAssetsOverride === "deny") {
                throw new ForbiddenError("Your Assets/ write access has been restricted by studio staff.");
            }
            if (policy.canWriteAssets || hasActiveAssetsClaim) {
                return;
            }
            throw new ForbiddenError("Only supervisors, senior asset contributors, or permitted contributors may modify Assets/.");
        }
        if (hasAtLeast(user.role, Role.Supervisor)) {
            return;
        }
        const seniorAssetWriter =
            hasAtLeast(user.role, Role.SeniorContributor) && user.specialties.some((spec) => assetsWriterSpecialties.has(spec));
        if (hasActiveAssetsClaim || seniorAssetWriter) {
            return;
        }
        throw new ForbiddenError("Only supervisors, senior asset contributors, or active Assets claimers may modify Assets/.");
    }

    if (hasAtLeast(user.role, Role.Supervisor)) {
        const supervised = supervisedDepartmentSlugsOf(user);
        if (
            (classified.departmentSlug !== null && supervised.has(classified.departmentSlug)) ||
            isActiveShotClaimer(classified.shot, user.id)
        ) {
            return;
        }
        throw new ForbiddenError(
            `Supervisors can only modify Shots under their supervised departments or claimed tasks (${classified.path}).`
        );
    }

    if (!isActiveShotClaimer(classified.shot, user.id)) {
        throw new ForbiddenError(`You can only push files inside a Grab-box task you currently hold (${classified.path}).`);
    }

    const expectedDept = classified.shot?.departmentSlug ?? (classified.shot ? shotTypeToDepartment[classified.shot.shotType] : null);
    if (expectedDept !== null && classified.departmentSlug !== expectedDept) {
        throw new ForbiddenError(`Shot ${classified.shot?.shotCode} belongs under Shots/${expectedDept}/.`);
    }
}

export function syncStorageKeyForSha(sha256: string): string {
    return `sync/objects/${sha256}`;
}

export function stagingStorageKeyForSha(userId: string, sha256: string): string {
    return `sync/staging/${userId}/${sha256}`;
}
