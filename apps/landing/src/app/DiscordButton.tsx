"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { DISCORD_URL, DISCORD_WIDGET_URL } from "./content";

interface DiscordWidgetMember {
    readonly id: string;
    readonly username: string;
    readonly status: string;
    readonly avatar_url: string;
    readonly game?: { readonly name?: string };
}

interface DiscordWidgetData {
    readonly id: string;
    readonly name: string;
    readonly instant_invite: string | null;
    readonly members: readonly DiscordWidgetMember[];
    readonly presence_count: number;
}

interface DiscordButtonProps {
    readonly label?: string;
    readonly variant?: "primary" | "secondary";
    readonly className?: string;
}

const WIDGET_CACHE_TTL_MS = 5 * 60 * 1000;
const DISCORD_MARK_PATH =
    "M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z";
const STATUS_COLORS: Record<string, string> = {
    online: "bg-[#23a55a]",
    idle: "bg-[#f0b232]",
    dnd: "bg-[#f23f43]"
};

let cachedWidget: DiscordWidgetData | null = null;
let cachedAt = 0;
let inFlightRequest: Promise<DiscordWidgetData | null> | null = null;

async function fetchDiscordWidget(): Promise<DiscordWidgetData | null> {
    const now = Date.now();
    if (cachedWidget && now - cachedAt < WIDGET_CACHE_TTL_MS) {
        return cachedWidget;
    }
    if (inFlightRequest) {
        return inFlightRequest;
    }

    // dedupe widget fetches across hover triggers and respect 5m cdn cache
    inFlightRequest = (async () => {
        try {
            const response = await fetch(DISCORD_WIDGET_URL, { cache: "default" });
            if (!response.ok) {
                return cachedWidget;
            }
            const json = (await response.json()) as DiscordWidgetData;
            cachedWidget = json;
            cachedAt = Date.now();
            return json;
        } catch {
            return cachedWidget;
        } finally {
            inFlightRequest = null;
        }
    })();

    return inFlightRequest;
}

function positionCardFallback(trigger: HTMLElement, card: HTMLElement): void {
    const rect = trigger.getBoundingClientRect();
    const width = card.offsetWidth || 328;
    const height = card.offsetHeight || 280;
    const gap = 12;
    const margin = 16;

    const centeredLeft = rect.left + rect.width / 2 - width / 2;
    const left = Math.max(margin, Math.min(window.innerWidth - width - margin, centeredLeft));

    const fitsAbove = rect.top - height - gap >= margin;
    const top = fitsAbove ? rect.top - height - gap : Math.min(window.innerHeight - height - margin, rect.bottom + gap);

    card.style.setProperty("--discord-card-left", `${Math.round(left)}px`);
    card.style.setProperty("--discord-card-top", `${Math.round(Math.max(margin, top))}px`);
    card.style.setProperty("--discord-card-transform", "none");
}

function supportsInterestInvokers(): boolean {
    return typeof HTMLAnchorElement !== "undefined" && "interestForElement" in HTMLAnchorElement.prototype;
}

export function DiscordButton({ label = "Discord", variant = "primary", className = "" }: DiscordButtonProps): ReactNode {
    const rawId = useId();
    const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
    const popoverId = `discord-widget-${safeId}`;
    const anchorIdent = `--discord-anchor-${safeId}`;

    const triggerRef = useRef<HTMLAnchorElement>(null);
    const cardRef = useRef<HTMLDivElement>(null);

    const [widget, setWidget] = useState<DiscordWidgetData | null>(() => cachedWidget);
    const [loading, setLoading] = useState(false);
    const [unavailable, setUnavailable] = useState(false);

    const ensureWidgetData = useCallback(() => {
        if (cachedWidget && Date.now() - cachedAt < WIDGET_CACHE_TTL_MS) {
            setWidget(cachedWidget);
            setUnavailable(false);
            return;
        }
        if (!cachedWidget) {
            setLoading(true);
        }
        void fetchDiscordWidget().then((data) => {
            setLoading(false);
            if (data) {
                setWidget(data);
                setUnavailable(false);
            } else if (!cachedWidget) {
                setUnavailable(true);
            }
        });
    }, []);

    useEffect(() => {
        // reposition non-anchor-positioned cards if live widget data changes height while open
        const trigger = triggerRef.current;
        const card = cardRef.current;
        if (!trigger || !card || CSS.supports("position-area: block-start") || !card.matches(":popover-open")) {
            return;
        }
        window.requestAnimationFrame(() => positionCardFallback(trigger, card));
    }, [widget, loading]);

    useEffect(() => {
        // warm cache right after hero renders so hover preview opens with live data immediately
        const timer = window.setTimeout(() => {
            ensureWidgetData();
        }, 1200);
        return () => window.clearTimeout(timer);
    }, [ensureWidgetData]);

    useEffect(() => {
        const trigger = triggerRef.current;
        const card = cardRef.current;
        if (!trigger || !card) {
            return;
        }

        const syncAnchorFallback = () => {
            if (!CSS.supports("position-area: block-start")) {
                window.requestAnimationFrame(() => positionCardFallback(trigger, card));
            }
        };

        const onToggle = (event: Event) => {
            const toggleEvent = event as ToggleEvent;
            if (toggleEvent.newState === "open") {
                ensureWidgetData();
                syncAnchorFallback();
            }
        };
        card.addEventListener("toggle", onToggle);

        // native interestfor handles hover, focus, and escape in browsers that implement it
        if (supportsInterestInvokers()) {
            return () => {
                card.removeEventListener("toggle", onToggle);
            };
        }

        let openTimer = 0;
        let closeTimer = 0;
        const hasPopoverApi = "showPopover" in card && "hidePopover" in card;

        const showCard = () => {
            ensureWidgetData();
            window.clearTimeout(closeTimer);
            if (!hasPopoverApi) {
                return;
            }
            if (!card.matches(":popover-open")) {
                try {
                    (card as HTMLElement & { showPopover: (opts?: { source?: HTMLElement }) => void }).showPopover({ source: trigger });
                } catch {
                    // fallback when showPopover rejects object options or duplicate open
                    try {
                        card.showPopover();
                    } catch {
                        // ignore unsupported state transitions
                    }
                }
            }
            syncAnchorFallback();
        };

        const hideCard = () => {
            window.clearTimeout(openTimer);
            if (!hasPopoverApi) {
                return;
            }
            if (card.matches(":popover-open")) {
                try {
                    card.hidePopover();
                } catch {
                    // ignore
                }
            }
        };

        const scheduleOpen = () => {
            window.clearTimeout(closeTimer);
            ensureWidgetData();
            if (card.matches(":popover-open")) {
                return;
            }
            openTimer = window.setTimeout(showCard, 120);
        };

        const scheduleClose = () => {
            window.clearTimeout(openTimer);
            closeTimer = window.setTimeout(hideCard, 180);
        };

        const cancelClose = () => {
            window.clearTimeout(closeTimer);
        };

        const onTriggerFocus = () => {
            if (trigger.matches(":focus-visible")) {
                showCard();
            }
        };

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && card.matches(":popover-open")) {
                hideCard();
            }
        };

        trigger.addEventListener("mouseenter", scheduleOpen);
        trigger.addEventListener("mouseleave", scheduleClose);
        trigger.addEventListener("focus", onTriggerFocus);
        trigger.addEventListener("blur", scheduleClose);
        card.addEventListener("mouseenter", cancelClose);
        card.addEventListener("mouseleave", scheduleClose);
        document.addEventListener("keydown", onKeyDown);

        return () => {
            window.clearTimeout(openTimer);
            window.clearTimeout(closeTimer);
            card.removeEventListener("toggle", onToggle);
            trigger.removeEventListener("mouseenter", scheduleOpen);
            trigger.removeEventListener("mouseleave", scheduleClose);
            trigger.removeEventListener("focus", onTriggerFocus);
            trigger.removeEventListener("blur", scheduleClose);
            card.removeEventListener("mouseenter", cancelClose);
            card.removeEventListener("mouseleave", scheduleClose);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [ensureWidgetData]);

    const buttonVariantClass = variant === "primary" ? "mc-btn-primary" : "mc-btn-secondary";
    const interestProps: Record<string, string> = { interestfor: popoverId };
    const popoverProps: Record<string, string> = { popover: "hint" };
    const triggerAnchorStyle = { anchorName: anchorIdent } as CSSProperties;
    const cardAnchorStyle = { positionAnchor: anchorIdent } as CSSProperties;

    return (
        <>
            <a
                ref={triggerRef}
                href={DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-describedby={popoverId}
                onMouseEnter={ensureWidgetData}
                onFocus={ensureWidgetData}
                style={triggerAnchorStyle}
                {...interestProps}
                className={`focus-ring ${buttonVariantClass} inline-flex min-h-11 items-center justify-center gap-2 px-5 py-1.5 font-mc text-xs leading-none font-bold tracking-[0.16em] uppercase select-none ${className}`.trim()}
            >
                <svg viewBox="0 0 24 24" fill="currentColor" className="size-4 shrink-0" aria-hidden="true">
                    <path d={DISCORD_MARK_PATH} />
                </svg>
                <span>{label}</span>
                <span className="sr-only"> (opens in a new tab)</span>
            </a>

            <div ref={cardRef} id={popoverId} role="tooltip" style={cardAnchorStyle} {...popoverProps} className="discord-widget-popover">
                <div className="w-[min(19.5rem,calc(100vw-2rem))] overflow-hidden rounded-sm border border-white/14 bg-[#10131c]/96 text-left text-[#f4f4f5] shadow-[0_18px_42px_rgba(0,0,0,0.82)] backdrop-blur-md">
                    {/* discord server header banner */}
                    <div className="flex items-center justify-between gap-2 bg-[#5865f2] px-3.5 py-2.5 text-white">
                        <div className="flex min-w-0 items-center gap-2">
                            <svg viewBox="0 0 24 24" fill="currentColor" className="size-4.5 shrink-0" aria-hidden="true">
                                <path d={DISCORD_MARK_PATH} />
                            </svg>
                            <span className="truncate font-mc text-xs font-bold tracking-wider uppercase">
                                {widget?.name ?? "Project Stairway"}
                            </span>
                        </div>
                        {widget !== null && (
                            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-black/25 px-2 py-0.5 text-[11px] font-semibold">
                                <span className="size-2 rounded-full bg-[#23a55a]" aria-hidden="true" />
                                <span className="tabular-nums">{widget.presence_count} online</span>
                            </span>
                        )}
                    </div>

                    {/* guild activity preview */}
                    <div className="p-3">
                        {loading && widget === null ? (
                            <div className="space-y-2 py-1.5" aria-hidden="true">
                                <div className="h-3 w-28 animate-pulse rounded bg-white/10" />
                                <div className="h-6 w-full animate-pulse rounded bg-white/8" />
                                <div className="h-6 w-5/6 animate-pulse rounded bg-white/8" />
                                <div className="h-6 w-2/3 animate-pulse rounded bg-white/8" />
                            </div>
                        ) : unavailable && widget === null ? (
                            <p className="py-1 text-xs leading-relaxed text-white/75">
                                Join our Discord server to follow film updates, vote in community polls, and talk with the crew.
                            </p>
                        ) : widget !== null && widget.members.length > 0 ? (
                            <div className="space-y-1.5">
                                <p className="px-1 text-[10px] font-semibold tracking-[0.14em] text-white/50 uppercase">Members Online</p>
                                <ul data-section-scroll="true" className="max-h-40 space-y-1 overflow-y-auto pr-1">
                                    {widget.members.map((member) => {
                                        const dotColor = STATUS_COLORS[member.status] ?? "bg-white/40";
                                        return (
                                            <li
                                                key={member.id}
                                                className="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-xs text-white/90 hover:bg-white/[0.04]"
                                            >
                                                <div className="flex min-w-0 items-center gap-2">
                                                    <span className="relative inline-flex size-5.5 shrink-0">
                                                        <img
                                                            src={member.avatar_url}
                                                            alt=""
                                                            width={22}
                                                            height={22}
                                                            loading="lazy"
                                                            decoding="async"
                                                            className="size-5.5 rounded-full object-cover"
                                                        />
                                                        <span
                                                            aria-hidden="true"
                                                            className={`absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-[#10131c] ${dotColor}`}
                                                        />
                                                    </span>
                                                    <span className="truncate font-medium">{member.username}</span>
                                                    {/* the status dot is colour only (WCAG 1.4.1), so name the status too */}
                                                    <span className="sr-only">
                                                        , {member.status === "dnd" ? "do not disturb" : member.status}
                                                    </span>
                                                </div>
                                                {member.game?.name && (
                                                    <span className="max-w-24 shrink-0 truncate text-[10px] text-white/65">
                                                        {member.game.name}
                                                    </span>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        ) : widget !== null ? (
                            <p className="py-1 text-xs leading-relaxed text-white/75">
                                Join our Discord server to follow film updates, vote in community polls, and talk with the crew.
                            </p>
                        ) : null}
                    </div>
                </div>
            </div>
        </>
    );
}
