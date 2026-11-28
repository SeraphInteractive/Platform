import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/Lib/Utils";

interface StatTileProps {
    readonly label: string;
    readonly value: ReactNode;
    readonly hint?: ReactNode;
    readonly href?: Route;
    readonly emphasis?: boolean;
}

export function StatTile({ label, value, hint, href, emphasis = false }: StatTileProps): ReactNode {
    const body = (
        <div
            className={cn(
                "bg-card border-border/80 flex h-full flex-col gap-1.5 rounded-md border px-4 py-3 transition-colors",
                href !== undefined && "hover:border-border hover:bg-accent/40",
                emphasis && "border-primary/35"
            )}
        >
            <span className="text-muted-foreground text-xs font-medium">{label}</span>
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="text-2xl leading-none font-semibold tracking-tight tabular-nums">{value}</span>
                {hint !== undefined && <span className="text-muted-foreground text-xs">{hint}</span>}
            </div>
        </div>
    );
    return href === undefined ? (
        body
    ) : (
        <Link href={href} className="focus-visible:ring-ring block focus-visible:ring-2 focus-visible:outline-none">
            {body}
        </Link>
    );
}
