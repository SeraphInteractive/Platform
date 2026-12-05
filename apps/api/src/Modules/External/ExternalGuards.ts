import { and, inArray, or, isNull, type SQL } from "drizzle-orm";
import type { FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { ApplicationError, ErrorCode, ForbiddenError, NotFoundError, UnauthorizedError } from "../../Common/Errors/ApplicationError.js";
import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import { shots } from "../../Infrastructure/Database/Schema.js";
import type { ExternalPrincipal, ExternalScope } from "./ExternalTypes.js";

export function externalPrincipalOf(request: FastifyRequest): ExternalPrincipal {
    if (request.externalPrincipal === null) {
        throw new UnauthorizedError();
    }
    return request.externalPrincipal;
}

/** Throws 403 INSUFFICIENT_SCOPE listing every missing scope. */
export function assertScopes(principal: ExternalPrincipal, ...required: readonly ExternalScope[]): void {
    const missing = required.filter((scope) => !principal.scopes.has(scope));
    if (missing.length > 0) {
        throw new ApplicationError(
            403,
            ErrorCode.InsufficientScope,
            `This credential lacks the required scope: ${missing.join(" ")}.`,
            missing.map((scope) => ({ path: "scope", code: scope, message: `missing scope ${scope}` })),
            { "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${missing.join(" ")}"` }
        );
    }
}

/** Requires every listed scope. Scopes are the intersection of the credential and the client's grants. */
export function requireScopes(...required: readonly ExternalScope[]): preHandlerAsyncHookHandler {
    return async function (request: FastifyRequest): Promise<void> {
        assertScopes(externalPrincipalOf(request), ...required);
        await Promise.resolve();
    };
}

/** Review decisions and approvals need a real Stairway user, never a machine credential. */
export function requireUserCredential(principal: ExternalPrincipal): AuthenticatedUser {
    if (principal.user === null) {
        throw new ForbiddenError("This action requires a user-delegated credential.", ErrorCode.Forbidden);
    }
    return principal.user;
}

/** Project/department allow-lists on the client, as a SQL condition over `shots`. Empty list means unrestricted. */
export function visibleShotsFilter(principal: ExternalPrincipal): SQL | undefined {
    const conditions: SQL[] = [];
    if (principal.client.projectIds.length > 0) {
        conditions.push(inArray(shots.projectId, [...principal.client.projectIds]));
    }
    if (principal.client.departmentIds.length > 0) {
        const byDepartment = inArray(shots.departmentId, [...principal.client.departmentIds]);
        conditions.push(or(byDepartment, isNull(shots.departmentId)) ?? byDepartment);
    }
    return conditions.length === 0 ? undefined : and(...conditions);
}

/** 404 (not 403) so the existence of out-of-scope resources is not disclosed. */
export function assertShotVisible(
    principal: ExternalPrincipal,
    shot: { readonly projectId: string | null; readonly departmentId: string | null },
    what = "Task"
): void {
    const { projectIds, departmentIds } = principal.client;
    const projectOk = projectIds.length === 0 || (shot.projectId !== null && projectIds.includes(shot.projectId));
    const departmentOk = departmentIds.length === 0 || shot.departmentId === null || departmentIds.includes(shot.departmentId);
    if (!projectOk || !departmentOk) {
        throw new NotFoundError(what);
    }
}

export function assertProjectVisible(principal: ExternalPrincipal, projectId: string, what = "Project"): void {
    const { projectIds } = principal.client;
    if (projectIds.length > 0 && !projectIds.includes(projectId)) {
        throw new NotFoundError(what);
    }
}
