"use client";

import type { UserSummaryDto } from "@platform/contracts";
import type { ReactNode } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/Components/Ui/avatar";
import { safeHttpUrl } from "@/Lib/SafeUrl";
import { cn } from "@/Lib/Utils";

type UserChipSize = "xs" | "sm" | "default";

const avatarSizes: Readonly<Record<UserChipSize, { readonly box: string; readonly fallback: string }>> = {
    xs: { box: "size-4", fallback: "text-[8px]" },
    sm: { box: "size-5", fallback: "text-[9px]" },
    default: { box: "size-6", fallback: "text-[10px]" }
};

interface UserChipProps {
    readonly user: UserSummaryDto | null | undefined;
    readonly fallback?: string;
    readonly prefix?: string;
    readonly size?: UserChipSize;
    readonly className?: string;
}

export function UserChip({ user, fallback = "Unknown", prefix = "", size = "sm", className }: UserChipProps): ReactNode {
    const label = user !== null && user !== undefined ? `${prefix}${user.username}` : fallback;
    const initials = user !== null && user !== undefined ? user.username.slice(0, 2).toUpperCase() : "?";
    const avatarUrl = user?.avatarUrl ? safeHttpUrl(user.avatarUrl) : null;
    const dims = avatarSizes[size];

    return (
        <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
            <Avatar size={size === "default" ? "default" : "sm"} className={cn(dims.box, "shrink-0 border")}>
                {avatarUrl !== null && <AvatarImage src={avatarUrl} alt="" />}
                <AvatarFallback className={cn(dims.fallback, "font-semibold")}>{initials}</AvatarFallback>
            </Avatar>
            <span className="text-foreground truncate font-medium">{label}</span>
        </span>
    );
}
