import {
    moderatedUserSchema,
    userSchema,
    userSummarySchema,
    type ModeratedUserDto,
    type UserDto,
    type UserSummaryDto
} from "@platform/contracts";
import { toIso } from "../../Common/Http/Schemas.js";
import type { UserRecord } from "../../Infrastructure/Database/Schema.js";

export { moderatedUserSchema, userSchema, userSummarySchema };

export function avatarUrlOf(discordId: string | null, avatar: string | null): string | null {
    if (discordId === null || avatar === null || !/^(?:a_)?[a-f0-9]{32}$/u.test(avatar)) {
        return null;
    }
    const extension = avatar.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.${extension}`;
}

export function toUserResponse(user: UserRecord): UserDto {
    const isDeleted = user.deletedAt !== null;
    const label = isDeleted ? (user.creditAnonymized ? "Anonymous contributor" : "Deleted user") : user.discordUsername;
    return {
        id: user.id,
        discordId: user.discordId,
        username: label,
        avatarUrl: isDeleted ? null : avatarUrlOf(user.discordId, user.discordAvatar),
        role: user.role,
        specialties: user.specialties,
        isBlacklisted: user.isBlacklisted,
        isOnboarded: user.onboardedAt !== null,
        termsVersion: user.termsVersion,
        isVerified: user.emailVerifiedAt !== null,
        deletionRequestedAt: toIso(user.deletionRequestedAt),
        deletionScheduledFor: toIso(user.deletionScheduledFor),
        creditAnonymized: user.creditAnonymized,
        createdAt: toIso(user.createdAt)
    };
}

export function toModeratedUserResponse(user: UserRecord): ModeratedUserDto {
    return {
        ...toUserResponse(user),
        blacklistReason: user.blacklistReason,
        blacklistedAt: toIso(user.blacklistedAt)
    };
}

export interface UserSummaryOptions {
    readonly respectCreditAnonymity?: boolean;
}

export function toUserSummary(
    user: {
        readonly id: string;
        readonly discordId: string | null;
        readonly discordUsername: string;
        readonly discordAvatar: string | null;
        readonly creditAnonymized?: boolean;
        readonly deletedAt?: Date | null;
    },
    options?: UserSummaryOptions
): UserSummaryDto {
    const isDeleted = user.deletedAt !== undefined && user.deletedAt !== null;
    const anonymizeCredit = options?.respectCreditAnonymity === true && user.creditAnonymized === true;
    if (isDeleted || anonymizeCredit) {
        return {
            id: user.id,
            username: user.creditAnonymized === true ? "Anonymous contributor" : "Deleted user",
            avatarUrl: null
        };
    }
    return {
        id: user.id,
        username: user.discordUsername,
        avatarUrl: avatarUrlOf(user.discordId, user.discordAvatar)
    };
}
