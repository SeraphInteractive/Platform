"use client";

import { Clock, Lock } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { formatDateTime, formatRemainingParts } from "@/Lib/Format";
import { cn } from "@/Lib/Utils";

export interface CountdownTimerProps {
    readonly targetDate: string | Date | null | undefined;
    readonly prefix?: string;
    readonly expiredLabel?: string;
    readonly icon?: "clock" | "lock" | "none";
    readonly className?: string;
}

export function CountdownTimer({ targetDate, prefix, expiredLabel = "Ended", icon = "clock", className }: CountdownTimerProps): ReactNode {
    const [now, setNow] = useState(() => Date.now());

    const targetTime = targetDate ? (typeof targetDate === "string" ? new Date(targetDate).getTime() : targetDate.getTime()) : 0;
    const diff = targetTime - now;

    // accelerate tick rate when time is running short
    const tickInterval = diff <= 3_600_000 ? 1000 : diff <= 86_400_000 ? 10_000 : 60_000;

    useEffect(() => {
        if (!targetDate) {
            return;
        }
        const timer = window.setInterval(() => {
            setNow(Date.now());
        }, tickInterval);
        return () => window.clearInterval(timer);
    }, [targetDate, tickInterval]);

    if (!targetDate) {
        return null;
    }

    const isExpired = diff <= 0;
    const isUrgent = diff > 0 && diff <= 3_600_000;
    const isWarning = diff > 3_600_000 && diff <= 86_400_000;

    const IconComponent = icon === "lock" ? Lock : icon === "clock" ? Clock : null;
    const parts = formatRemainingParts(diff, prefix);
    const isoDate = typeof targetDate === "string" ? targetDate : targetDate.toISOString();

    return (
        <time
            dateTime={isoDate}
            title={typeof targetDate === "string" ? formatDateTime(targetDate) : formatDateTime(isoDate)}
            suppressHydrationWarning
            className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-none transition-colors",
                isExpired
                    ? "bg-muted/40 text-muted-foreground border-border/50"
                    : isUrgent
                      ? "bg-destructive/12 text-destructive border-destructive/35"
                      : isWarning
                        ? "bg-amber-500/12 text-amber-400 border-amber-500/30"
                        : "bg-muted/35 text-muted-foreground border-border/60",
                className
            )}
        >
            {IconComponent && <IconComponent className="size-3 shrink-0 opacity-85" aria-hidden="true" />}
            {isExpired ? (
                <span className="font-medium">{expiredLabel}</span>
            ) : (
                <span className="inline-flex items-baseline gap-1">
                    {parts.prefix !== undefined && parts.prefix.length > 0 && (
                        <>
                            <span className="font-medium">{parts.prefix}</span>{" "}
                        </>
                    )}
                    <span className={cn("font-mono font-semibold tabular-nums", !isUrgent && !isWarning && "text-foreground")}>
                        {parts.value}
                    </span>
                </span>
            )}
        </time>
    );
}
