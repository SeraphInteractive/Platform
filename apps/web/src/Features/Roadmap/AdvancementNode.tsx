"use client";

import { useId, useState, type ReactNode } from "react";
import { cn } from "@/Lib/Utils";
import { frameSpritePath, type AdvancementFrameKind } from "./RoadmapIcons";

export type AdvancementState = "done" | "current" | "upcoming" | "root";

interface AdvancementNodeProps {
    readonly icon: string;
    readonly itemLabel: string;
    readonly frameKind: AdvancementFrameKind;
    readonly state: AdvancementState;
    readonly title: string;
    readonly description: string;
    readonly isSelected: boolean;
    readonly tooltipSide?: "top" | "bottom";
    readonly tooltipAlign?: "left" | "center" | "right";
    readonly onSelect: () => void;
}

const STATE_LABEL: Readonly<Record<AdvancementState, string>> = {
    done: "Completed",
    current: "In progress",
    upcoming: "Upcoming",
    root: "Pipeline"
};

const TITLE_TONE: Readonly<Record<AdvancementState, string>> = {
    done: "text-amber-300",
    current: "text-blue-300",
    upcoming: "text-zinc-300",
    root: "text-blue-300"
};

export function AdvancementNode({
    icon,
    itemLabel,
    frameKind,
    state,
    title,
    description,
    isSelected,
    tooltipSide = "bottom",
    tooltipAlign = "center",
    onSelect
}: AdvancementNodeProps): ReactNode {
    const obtained = state !== "upcoming";
    const frameSrc = frameSpritePath(frameKind, obtained);

    const alignClass = tooltipAlign === "left" ? "left-0" : tooltipAlign === "right" ? "right-0" : "left-1/2 -translate-x-1/2";
    // padding, not margin, so the pointer can cross the gap onto the tooltip (WCAG 1.4.13 hoverable)
    const sideClass = tooltipSide === "top" ? "bottom-full pb-2.5" : "top-full pt-2.5";
    const tooltipId = useId();
    const [tooltipDismissed, setTooltipDismissed] = useState(false);

    return (
        <div
            className="group relative flex shrink-0 items-center justify-center"
            onMouseLeave={() => setTooltipDismissed(false)}
            onBlur={() => setTooltipDismissed(false)}
        >
            <button
                type="button"
                aria-describedby={tooltipId}
                onKeyDown={(event) => {
                    // WCAG 1.4.13 dismissible: Escape hides the tooltip without moving focus
                    if (event.key === "Escape") {
                        setTooltipDismissed(true);
                    }
                }}
                onClick={onSelect}
                aria-label={`${title} - ${STATE_LABEL[state]}`}
                aria-current={state === "current" ? "step" : undefined}
                aria-pressed={isSelected}
                className={cn(
                    "relative flex size-9 shrink-0 cursor-pointer items-center justify-center transition-transform duration-100 select-none sm:size-[52px]",
                    "hover:-translate-y-0.5 active:translate-y-0 focus-visible:outline-none",
                    state === "current" &&
                        "ring-primary ring-offset-background focus-visible:ring-ring rounded-[3px] ring-2 ring-offset-2 focus-visible:ring-4",
                    isSelected &&
                        state !== "current" &&
                        "ring-offset-background ring-foreground/80 focus-visible:ring-ring rounded-[3px] ring-2 ring-offset-2 focus-visible:ring-4",
                    !isSelected &&
                        state !== "current" &&
                        "focus-visible:ring-ring focus-visible:ring-offset-background rounded-[3px] focus-visible:ring-2 focus-visible:ring-offset-2"
                )}
            >
                <img
                    src={frameSrc}
                    alt=""
                    aria-hidden="true"
                    draggable={false}
                    className={cn(
                        "pointer-events-none absolute inset-0 size-full [image-rendering:pixelated]",
                        !obtained && "brightness-[0.44] contrast-110"
                    )}
                />
                <img
                    src={icon}
                    alt={itemLabel}
                    draggable={false}
                    className={cn(
                        "pointer-events-none relative z-10 size-5 object-contain [image-rendering:pixelated] sm:size-8",
                        obtained ? "drop-shadow-[1px_1px_0_rgba(0,0,0,0.65)]" : "opacity-60 grayscale-[35%]"
                    )}
                />
                {state === "current" && (
                    <span aria-hidden="true" className="bg-primary absolute -top-1 -right-1 z-20 size-2 border border-black" />
                )}
            </button>

            {/* minimal minecraft tooltip: title and short description only */}
            <div
                id={tooltipId}
                role="tooltip"
                className={cn(
                    "absolute z-40 hidden w-56",
                    !tooltipDismissed && "md:group-hover:block md:group-has-focus-visible:block",
                    sideClass,
                    alignClass
                )}
            >
                <div className="rounded-[2px] border-2 border-[#3f444d] bg-[#141619]/95 px-3 py-2 text-left shadow-[0_0_0_2px_#0b0d10,0_12px_28px_rgba(0,0,0,0.75)]">
                    <p className={cn("text-[13px] font-semibold leading-tight", TITLE_TONE[state])}>{title}</p>
                    <p className="mt-1 text-xs leading-snug text-zinc-200">{description}</p>
                </div>
            </div>
        </div>
    );
}
