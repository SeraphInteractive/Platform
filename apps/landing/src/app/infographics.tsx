"use client";

import { useId, useState, type ReactNode } from "react";
import { DiscordButton } from "./DiscordButton";
import {
    APPLY_STATIONS,
    APP_URL,
    GOAL_STATIONS,
    PIPELINE_STATIONS,
    REGISTER_STATIONS,
    YOUTUBE_URL,
    type AdvancementFrameKind,
    type InfographicStation
} from "./content";

interface ButtonProps {
    readonly href: string;
    readonly label: string;
    readonly variant?: "primary" | "secondary";
    readonly external?: boolean;
}

function ActionButton({ href, label, variant = "primary", external = false }: ButtonProps): ReactNode {
    const cls = variant === "primary" ? "mc-btn-primary" : "mc-btn-secondary";

    return (
        <a
            href={href}
            {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            className={`focus-ring inline-flex min-h-11 items-center justify-center px-5 py-1.5 font-mc text-sm leading-none font-bold tracking-wide select-none ${cls}`}
        >
            <span>{label}</span>
            {external && <span className="sr-only"> (opens in a new tab)</span>}
        </a>
    );
}

function frameSrcFor(kind: AdvancementFrameKind): string {
    return `/advancements/frames/${kind}_frame_obtained.webp`;
}

function AdvancementPlate({
    station,
    sizeClass = "size-12 sm:size-13",
    iconClass = "size-7 sm:size-8"
}: {
    readonly station: InfographicStation;
    readonly sizeClass?: string;
    readonly iconClass?: string;
}): ReactNode {
    return (
        <div
            className={`relative flex shrink-0 items-center justify-center select-none motion-safe:transition-transform motion-safe:duration-150 group-hover:-translate-y-0.5 ${sizeClass}`}
            aria-hidden="true"
        >
            <img
                src={frameSrcFor(station.frame)}
                alt=""
                width={26}
                height={26}
                draggable={false}
                className="mc-pixel pointer-events-none absolute inset-0 size-full"
            />
            <img
                src={station.icon}
                alt=""
                width={16}
                height={16}
                draggable={false}
                className={`mc-pixel pointer-events-none relative z-10 object-contain drop-shadow-[1px_1px_0_rgba(0,0,0,0.7)] ${iconClass}`}
            />
        </div>
    );
}

function ConnectorDown({
    active,
    delayMs,
    responsive = false,
    widthClass = "w-12 sm:w-13"
}: {
    readonly active: boolean;
    readonly delayMs: number;
    readonly responsive?: boolean;
    readonly widthClass?: string;
}): ReactNode {
    return (
        <div data-active={active} aria-hidden="true" className={`justify-center ${widthClass} ${responsive ? "flex md:hidden" : "flex"}`}>
            <div
                style={{ transitionDelay: active ? `${delayMs}ms` : "0ms" }}
                className="mc-edge-v h-5 w-[4px] border-x border-black bg-[#e4ecf4]"
            />
        </div>
    );
}

function ConnectorRight({
    active,
    delayMs,
    compact = false
}: {
    readonly active: boolean;
    readonly delayMs: number;
    readonly compact?: boolean;
}): ReactNode {
    const widthClass = compact ? "w-5 lg:w-7 xl:w-9" : "w-8 lg:w-11";

    return (
        <div data-active={active} aria-hidden="true" className="hidden items-center md:mt-5 md:flex md:self-start">
            <div
                style={{ transitionDelay: active ? `${delayMs}ms` : "0ms" }}
                className={`mc-edge-h h-[4px] shrink-0 border-y border-black bg-[#e4ecf4] ${widthClass}`}
            />
        </div>
    );
}

function VerticalAdvancementStack({
    stations,
    active,
    children
}: {
    readonly stations: readonly InfographicStation[];
    readonly active: boolean;
    readonly children: ReactNode;
}): ReactNode {
    return (
        <div className="space-y-6">
            <div className="flex flex-col items-start">
                {stations.map((station, index) => (
                    <div key={station.id}>
                        <div
                            style={{ transitionDelay: active ? `${100 + index * 95}ms` : "0ms" }}
                            className={`group flex items-center gap-4 motion-safe:transition-[opacity,transform] motion-safe:duration-400 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] sm:gap-5 ${
                                active ? "opacity-100 motion-safe:translate-x-0" : "motion-safe:-translate-x-4 motion-safe:opacity-0"
                            }`}
                        >
                            <AdvancementPlate station={station} />
                            <div>
                                <div className="text-legible font-mc text-lg leading-snug font-bold tracking-wide text-white sm:text-xl">
                                    {station.label}
                                </div>
                                <div className="text-legible text-sm font-medium text-[#dde7f3]">{station.tag}</div>
                            </div>
                        </div>
                        {index < stations.length - 1 && (
                            <ConnectorDown active={active} delayMs={150 + index * 95} widthClass="w-12 sm:w-13" />
                        )}
                    </div>
                ))}
            </div>

            <div
                style={{ transitionDelay: active ? "420ms" : "0ms" }}
                className={`flex flex-wrap gap-3 pt-1 motion-safe:transition-[opacity,transform] motion-safe:duration-400 motion-safe:ease-out ${
                    active ? "opacity-100 motion-safe:translate-y-0" : "motion-safe:translate-y-2 motion-safe:opacity-0"
                }`}
            >
                {children}
            </div>
        </div>
    );
}

export function GoalInfographic({ active }: { readonly active: boolean }): ReactNode {
    return (
        <VerticalAdvancementStack stations={GOAL_STATIONS} active={active}>
            <ActionButton href={YOUTUBE_URL} label="Watch on YouTube" variant="secondary" external />
        </VerticalAdvancementStack>
    );
}

function PipelineStep({
    station,
    active,
    delayMs,
    alignClass
}: {
    readonly station: InfographicStation;
    readonly active: boolean;
    readonly delayMs: number;
    readonly alignClass: string;
}): ReactNode {
    const tooltipId = useId();
    // WCAG 1.4.13: the tooltip can be hovered, stays while hovered or focused, and Esc hides it without moving focus.
    const [dismissed, setDismissed] = useState(false);

    return (
        <div
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    setDismissed(true);
                }
            }}
            onMouseLeave={() => setDismissed(false)}
            onBlur={() => setDismissed(false)}
            style={{ transitionDelay: active ? `${delayMs}ms` : "0ms" }}
            className={`group relative motion-safe:transition-[opacity,transform] motion-safe:duration-400 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] ${
                active ? "opacity-100 motion-safe:translate-y-0" : "motion-safe:translate-y-4 motion-safe:opacity-0"
            }`}
        >
            <button
                type="button"
                aria-describedby={station.info ? tooltipId : undefined}
                className="focus-ring flex min-h-11 cursor-default items-center gap-3.5 rounded-sm text-left md:flex-col md:items-start md:gap-2.5"
            >
                <AdvancementPlate station={station} sizeClass="size-11 lg:size-12" iconClass="size-6 lg:size-7" />
                <div>
                    <div className="text-legible font-mc text-base leading-snug font-bold tracking-wide text-white whitespace-nowrap lg:text-lg">
                        {station.label}
                    </div>
                    <div className="text-legible text-xs font-medium text-[#dde7f3] whitespace-nowrap lg:text-sm">{station.tag}</div>
                </div>
            </button>

            {station.info && (
                <div
                    id={tooltipId}
                    role="tooltip"
                    className={`absolute bottom-full z-40 hidden w-52 pb-2.5 ${dismissed ? "" : "group-focus-within:block group-hover:block"} ${alignClass}`}
                >
                    <p className="rounded-lg border border-white/15 bg-[#11141b]/92 px-3 py-2 text-left text-xs leading-relaxed text-zinc-100 shadow-xl backdrop-blur-md">
                        {station.info}
                    </p>
                </div>
            )}
        </div>
    );
}

export function PipelineInfographic({ active }: { readonly active: boolean }): ReactNode {
    const lastIndex = PIPELINE_STATIONS.length - 1;

    return (
        <div className="flex flex-col md:flex-row md:items-start md:justify-between md:gap-1">
            {PIPELINE_STATIONS.map((station, index) => {
                const alignClass =
                    index === 0
                        ? "left-0"
                        : index >= lastIndex - 1
                          ? "left-0 md:left-auto md:right-0"
                          : "left-0 md:left-1/2 md:-translate-x-1/2";

                return (
                    <div key={station.id} className="contents">
                        <PipelineStep station={station} active={active} delayMs={100 + index * 80} alignClass={alignClass} />
                        {index < lastIndex && (
                            <>
                                <ConnectorDown active={active} delayMs={130 + index * 80} responsive widthClass="w-11" />
                                <ConnectorRight active={active} delayMs={140 + index * 80} compact />
                            </>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

export function RegisterInfographic({ active }: { readonly active: boolean }): ReactNode {
    return (
        <VerticalAdvancementStack stations={REGISTER_STATIONS} active={active}>
            <ActionButton href={APP_URL} label="Open Studio" variant="primary" />
            <DiscordButton label="Join Discord" variant="secondary" className="text-sm tracking-wide" />
        </VerticalAdvancementStack>
    );
}

export function ApplyInfographic({ active }: { readonly active: boolean }): ReactNode {
    return (
        <div className="space-y-6">
            <div className="flex flex-col md:flex-row md:items-start md:gap-2 lg:gap-3">
                {APPLY_STATIONS.map((station, index) => (
                    <div key={station.id} className="contents">
                        <div
                            style={{ transitionDelay: active ? `${100 + index * 90}ms` : "0ms" }}
                            className={`group flex items-center gap-3.5 motion-safe:transition-[opacity,transform] motion-safe:duration-400 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] md:flex-col md:items-start md:gap-2.5 ${
                                active ? "opacity-100 motion-safe:translate-y-0" : "motion-safe:translate-y-3 motion-safe:opacity-0"
                            }`}
                        >
                            <AdvancementPlate station={station} sizeClass="size-11 sm:size-12" iconClass="size-6 sm:size-7" />
                            <div>
                                <div className="text-legible font-mc text-base leading-snug font-bold tracking-wide text-white sm:text-lg">
                                    {station.label}
                                </div>
                                <div className="text-legible text-xs font-medium text-[#dde7f3] sm:text-sm">{station.tag}</div>
                            </div>
                        </div>
                        {index < APPLY_STATIONS.length - 1 && (
                            <>
                                <ConnectorDown active={active} delayMs={140 + index * 90} responsive widthClass="w-11 sm:w-12" />
                                <ConnectorRight active={active} delayMs={150 + index * 90} />
                            </>
                        )}
                    </div>
                ))}
            </div>

            <div
                style={{ transitionDelay: active ? "450ms" : "0ms" }}
                className={`flex flex-wrap gap-3 motion-safe:transition-[opacity,transform] motion-safe:duration-400 motion-safe:ease-out ${
                    active ? "opacity-100 motion-safe:translate-y-0" : "motion-safe:translate-y-2 motion-safe:opacity-0"
                }`}
            >
                <ActionButton href={APP_URL} label="REGISTER NOW!" variant="primary" />
                <ActionButton href={`${APP_URL}/positions`} label="Open Positions" variant="secondary" />
            </div>
        </div>
    );
}
