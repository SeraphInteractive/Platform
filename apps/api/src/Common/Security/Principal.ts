import { Role, type Specialty } from "../../Domain/Roles.js";

export type TokenScope = "full" | "workspace";

export interface AuthenticatedUser {
    readonly id: string;
    readonly discordId: string;
    readonly discordUsername: string;
    readonly role: Role;
    readonly specialties: readonly Specialty[];
    readonly isBlacklisted: boolean;
    readonly termsVersion: string | null;
    readonly isVerified: boolean;
}

export interface UserPrincipal {
    readonly kind: "user";
    readonly user: AuthenticatedUser;
    readonly tokenId: string | null;
    readonly tokenScope: TokenScope;
    readonly isDelegated: boolean;
}

export interface ServicePrincipal {
    readonly kind: "service";
}

export type Principal = UserPrincipal | ServicePrincipal;

export interface Actor {
    readonly userId: string | null;
    readonly discordId: string | null;
    readonly role: Role;
    readonly specialties: readonly Specialty[];
    readonly displayName: string;
}

export interface UserActor extends Actor {
    readonly userId: string;
    readonly discordId: string;
}

export const serviceActor: Actor = Object.freeze({
    userId: null,
    discordId: null,
    role: Role.Supervisor,
    specialties: [],
    displayName: "Platform service"
});

export function actorFor(principal: Principal): Actor {
    if (principal.kind === "service") {
        return serviceActor;
    }
    return userActorFor(principal);
}

export function userActorFor(principal: UserPrincipal): UserActor {
    return {
        userId: principal.user.id,
        discordId: principal.user.discordId,
        role: principal.user.role,
        specialties: principal.user.specialties,
        displayName: principal.user.discordUsername
    };
}

export function actorOfUser(user: AuthenticatedUser): UserActor {
    return {
        userId: user.id,
        discordId: user.discordId,
        role: user.role,
        specialties: user.specialties,
        displayName: user.discordUsername
    };
}
