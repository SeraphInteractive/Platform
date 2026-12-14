"use client";

import type { EntryStatus, UserSummaryDto } from "@platform/contracts";
import { Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { Heading, type HeadingLevel } from "@/Components/Common/Heading";
import { MarkdownText } from "@/Components/Common/MarkdownText";
import { RelativeTime } from "@/Components/Common/RelativeTime";
import { EntryStatusBadge } from "@/Components/Common/StatusBadge";
import { Avatar, AvatarFallback, AvatarImage } from "@/Components/Ui/avatar";
import { safeHttpUrl } from "@/Lib/SafeUrl";
import { cn } from "@/Lib/Utils";
import { EntryMedia } from "./EntryMedia";

export interface EntryCardProps {
    readonly title: string;
    readonly description: string | null;
    readonly status: EntryStatus;
    readonly mediaUrl: string | null;
    /** A file the user just picked, previewed in place of `mediaUrl`. */
    readonly mediaFile?: File | null;
    readonly mediaKindHint?: "image" | "video" | null;
    readonly author: UserSummaryDto | null;
    readonly createdAt?: string;
    readonly isMyEntry?: boolean;
    readonly badgeLabel?: string;
    readonly onClick?: () => void;
    readonly headerSlot?: ReactNode;
    readonly footerSlot?: ReactNode;
    /** Level of the title heading: one below the heading this card sits under. */
    readonly headingLevel?: HeadingLevel;
}

export function EntryCard({
    title,
    description,
    status,
    mediaUrl,
    mediaFile = null,
    mediaKindHint,
    author,
    createdAt,
    isMyEntry = false,
    badgeLabel,
    onClick,
    headerSlot,
    headingLevel = 3,
    footerSlot
}: EntryCardProps): ReactNode {
    const authorAvatar = author?.avatarUrl ? safeHttpUrl(author.avatarUrl) : null;
    const tagLabel = badgeLabel ?? (isMyEntry ? "Your Entry" : null);

    return (
        <article
            className={cn(
                "group bg-card text-card-foreground hover:border-primary/50 relative flex flex-col overflow-hidden rounded-xl border shadow-xs transition-all duration-200 hover:shadow-md has-[[data-card-open]:focus-visible]:ring-ring has-[[data-card-open]:focus-visible]:ring-2",
                isMyEntry && "border-primary/30 bg-primary/[0.02]"
            )}
        >
            <div className="bg-muted/40 relative aspect-video w-full overflow-hidden border-b">
                {mediaUrl !== null || mediaFile !== null ? (
                    <EntryMedia
                        url={mediaUrl}
                        file={mediaFile}
                        mediaKindHint={mediaKindHint}
                        title={title}
                        controls={false}
                        className="size-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                ) : (
                    <div className="text-muted-foreground bg-muted/20 flex size-full flex-col items-center justify-center gap-1.5">
                        <Sparkles className="size-8 stroke-[1.25]" aria-hidden="true" />
                        <span className="text-[11px] font-medium tracking-wide">Pitch Idea</span>
                    </div>
                )}
                {tagLabel !== null && (
                    <div className="absolute top-2 left-2 flex items-center gap-1.5">
                        <span className="bg-primary/95 text-primary-foreground border-primary/40 rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wide shadow-xs backdrop-blur-xs">
                            {tagLabel}
                        </span>
                    </div>
                )}
                <div className="absolute top-2 right-2">
                    <EntryStatusBadge status={status} />
                </div>
            </div>

            <div className="flex flex-1 flex-col gap-2 p-3.5">
                {headerSlot}
                <Heading
                    level={headingLevel}
                    className="group-hover:text-primary line-clamp-2 text-sm font-semibold leading-snug transition-colors"
                >
                    {onClick !== undefined ? (
                        <button
                            type="button"
                            onClick={onClick}
                            data-card-open
                            className="text-left focus-visible:outline-none after:absolute after:inset-0 after:content-['']"
                        >
                            {title}
                        </button>
                    ) : (
                        title
                    )}
                </Heading>

                {description !== null && description.trim().length > 0 && (
                    <MarkdownText compact disableLinks className="text-muted-foreground text-xs leading-relaxed">
                        {description}
                    </MarkdownText>
                )}

                <div className="text-muted-foreground mt-auto flex items-center justify-between gap-2 border-t pt-2.5 text-xs">
                    {footerSlot ?? (
                        <>
                            {author !== null ? (
                                <div className="flex min-w-0 items-center gap-1.5">
                                    <Avatar size="sm" className="size-5 border">
                                        {authorAvatar !== null && <AvatarImage src={authorAvatar} alt="" />}
                                        <AvatarFallback className="text-[9px] font-semibold">
                                            {author.username.slice(0, 2).toUpperCase()}
                                        </AvatarFallback>
                                    </Avatar>
                                    <span className="text-foreground truncate font-medium">
                                        {isMyEntry ? "You" : `@${author.username}`}
                                    </span>
                                </div>
                            ) : isMyEntry ? (
                                <span className="text-primary font-medium">Submitted by you</span>
                            ) : (
                                <span className="text-muted-foreground">Community pitch</span>
                            )}

                            {createdAt !== undefined ? (
                                <span className="text-muted-foreground shrink-0 text-[11px]">
                                    <RelativeTime value={createdAt} />
                                </span>
                            ) : (
                                <span className="text-muted-foreground shrink-0 text-[11px]">just now</span>
                            )}
                        </>
                    )}
                </div>
            </div>
        </article>
    );
}
