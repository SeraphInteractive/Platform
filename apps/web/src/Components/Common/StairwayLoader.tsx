import type { ReactNode } from "react";
import { cn } from "@/Lib/Utils";

interface StairwayLoaderProps {
    readonly size?: "sm" | "md" | "lg";
    readonly className?: string;
    readonly label?: string;
    /** Use on pages that are not loading (404, errors): no status role, and the animation plays once instead of looping. */
    readonly decorative?: boolean;
}

const sizeClasses = {
    sm: "size-24",
    md: "size-36",
    lg: "size-48"
} as const;

export function StairwayLoader({ size = "md", className, label, decorative = false }: StairwayLoaderProps): ReactNode {
    const status = decorative
        ? { "aria-hidden": true }
        : { role: "status", "aria-live": "polite" as const, "aria-label": label ?? "Loading" };
    return (
        <div className={cn("flex flex-col items-center justify-center gap-3", className)} {...status}>
            <div className={cn("relative pointer-events-none select-none overflow-hidden", sizeClasses[size])}>
                <video
                    autoPlay
                    loop={!decorative}
                    muted
                    playsInline
                    preload="auto"
                    aria-hidden="true"
                    tabIndex={-1}
                    className="h-full w-full object-contain invert mix-blend-multiply motion-reduce:hidden dark:invert-0 dark:mix-blend-screen"
                >
                    <source src="/branding/stairway-loop.webm" type="video/webm" />
                    <source src="/branding/stairway-loop.mp4" type="video/mp4" />
                </video>
                {/* reduced motion: a still logo instead of the looping animation */}
                <img src="/branding/logo.svg" alt="" className="hidden h-full w-full object-contain p-6 motion-reduce:block" />
            </div>
            {label !== undefined && label !== "" && <p className="text-muted-foreground font-mono text-xs tracking-wider">{label}</p>}
        </div>
    );
}
