import { DepartmentSlug, departmentDefinitions, type ShotType, shotTypeToDepartment, WorkspaceRootKind } from "@platform/contracts";
import path from "node:path";
import { ErrorCode, ForbiddenError, UnprocessableError } from "../../Common/Errors/ApplicationError.js";
import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import { ShotStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";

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

export function assertCanReadWorkspace(user: AuthenticatedUser): void {
    if (user.isBlacklisted) {
        throw new ForbiddenError("Your account cannot access studio workspace files.");
    }
    if (!hasAtLeast(user.role, Role.Contributor)) {
        throw new ForbiddenError("Contributor role approval is required to access the studio workspace.");
    }
}

export function assertCanWriteClassifiedPath(
    user: AuthenticatedUser,
    classified: ClassifiedWorkspacePath,
    hasActiveAssetsClaim: boolean
): void {
    assertCanReadWorkspace(user);
    if (hasAtLeast(user.role, Role.Admin)) {
        return;
    }

    if (hasAtLeast(user.role, Role.Supervisor)) {
        if (classified.rootKind === WorkspaceRootKind.Assets) {
            return;
        }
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

    if (classified.rootKind === WorkspaceRootKind.Assets) {
        if (hasActiveAssetsClaim) {
            return;
        }
        throw new ForbiddenError("Only supervisors or contributors with an active Assets claim may modify Assets/.");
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
