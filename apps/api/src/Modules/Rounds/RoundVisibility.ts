import type { AuthenticatedUser } from "../../Common/Security/Principal.js";
import { RoundStatus } from "../../Domain/Enums.js";
import { hasAtLeast, Role } from "../../Domain/Roles.js";

export const hiddenRoundStatuses: readonly RoundStatus[] = [RoundStatus.Draft, RoundStatus.UnderReview];

export function canSeeDrafts(viewer: AuthenticatedUser | null): boolean {
    return viewer !== null && hasAtLeast(viewer.role, Role.Supervisor);
}

export function canViewRound(status: RoundStatus, viewer: AuthenticatedUser | null): boolean {
    return !hiddenRoundStatuses.includes(status) || canSeeDrafts(viewer);
}
