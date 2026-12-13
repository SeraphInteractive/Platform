"use client";

import type { MouseEvent, ReactNode } from "react";
// import Image from "next/image";
// import { DISCORD_URL, LEGAL_LINKS, PARTNERS, SECTIONS, YOUTUBE_URL } from "./content";
import { useStage } from "./stage";

// const NAV_SECTIONS = SECTIONS.filter((section) => section.id !== "home");
const HOME_ID = "home";

/*
function HangingChains({ className = "h-3.5" }: { readonly className?: string }): ReactNode {
    return (
        <div aria-hidden="true" className="flex w-full justify-between px-6">
            <img src="/ui/sign_chain.webp" alt="" width={2} height={4} draggable={false} className={`mc-pixel w-auto ${className}`} />
            <img src="/ui/sign_chain.webp" alt="" width={2} height={4} draggable={false} className={`mc-pixel w-auto ${className}`} />
        </div>
    );
}
*/

export function SiteChrome(): ReactNode {
    const { goTo } = useStage();
    // const { activeIndex, activeId, goTo } = useStage();
    // const pastHero = activeIndex > 0;
    // const isEndScreen = activeId === "apply";

    const handleNavClick = (event: MouseEvent<HTMLAnchorElement>, targetId: string) => {
        event.preventDefault();
        goTo(targetId);
    };

    return (
        <>
            {/* right-edge luminance buffer past hero so hanging sign stack stays legible */}
            {/*
            <div
                aria-hidden="true"
                className={`pointer-events-none fixed inset-y-0 right-0 z-20 hidden w-72 bg-linear-to-l from-[#0b0d12]/60 via-[#0b0d12]/20 to-transparent transition-opacity duration-500 md:block ${
                    pastHero ? "opacity-100" : "opacity-0"
                }`}
            />
            */}

            {/* desktop: hanging wooden sign chapter index revealed past the hero */}
            {/*
            <nav
                aria-label="Page sections"
                aria-hidden={!pastHero}
                className={`fixed top-1/2 right-7 z-30 hidden -translate-y-1/2 flex-col items-end lg:right-12 md:flex ${
                    pastHero ? "pointer-events-auto" : "pointer-events-none"
                }`}
            >
                <div
                    aria-hidden="true"
                    className={`w-36 motion-safe:transition-opacity motion-safe:duration-300 lg:w-44 ${
                        pastHero ? "opacity-100" : "opacity-0"
                    }`}
                >
                    <div
                        className="mc-pixel h-2 w-full bg-repeat-x shadow-[0_3px_8px_rgba(0,0,0,0.6)]"
                        style={{ backgroundImage: 'url("/ui/sign_bar.webp")', backgroundSize: "32px 8px" }}
                    />
                    <HangingChains className="h-3" />
                </div>

                <ul className="flex flex-col items-end">
                    {NAV_SECTIONS.map((section, index) => {
                        const isActive = pastHero && activeId === section.id;
                        const delayMs = pastHero ? index * 65 : (NAV_SECTIONS.length - 1 - index) * 30;

                        return (
                            <li
                                key={section.id}
                                style={{ transitionDelay: `${delayMs}ms` }}
                                className={`flex flex-col items-center motion-safe:transition-[opacity,transform] motion-safe:duration-400 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)] ${
                                    pastHero
                                        ? "opacity-100 motion-safe:translate-x-0"
                                        : "pointer-events-none opacity-0 motion-safe:translate-x-8"
                                }`}
                            >
                                <a
                                    href={`#${section.id}`}
                                    onClick={(e) => handleNavClick(e, section.id)}
                                    tabIndex={pastHero ? 0 : -1}
                                    aria-current={isActive ? "location" : undefined}
                                    className={`group focus-ring flex min-h-10 w-36 items-center justify-center px-3 py-1.5 text-center transition-transform lg:min-h-11 lg:w-44 ${
                                        isActive
                                            ? "mc-nav-sign-active motion-safe:-translate-x-1"
                                            : "mc-nav-sign motion-safe:hover:-translate-x-0.5"
                                    }`}
                                >
                                    <span
                                        className={`font-mc text-sm leading-none font-bold tracking-[0.08em] uppercase lg:text-base ${
                                            isActive
                                                ? "mc-glow-cyan text-white"
                                                : "mc-shadow-wood text-[#efe2cf] group-hover:text-[#ffffa0]"
                                        }`}
                                    >
                                        {section.label}
                                    </span>
                                </a>
                                {index < NAV_SECTIONS.length - 1 && <HangingChains className="h-2.5" />}
                            </li>
                        );
                    })}
                </ul>
            </nav>
            */}

            {/* mobile: crisp wooden sign strip pinned subtly at top past hero */}
            {/*
            <nav
                aria-label="Page sections"
                aria-hidden={!pastHero}
                className={`fixed inset-x-0 top-0 z-30 flex justify-center bg-linear-to-b from-[#0b0d12]/82 via-[#0b0d12]/40 to-transparent px-3 pt-3 pb-3 motion-safe:transition-[opacity,transform] motion-safe:duration-400 md:hidden ${
                    pastHero
                        ? "pointer-events-auto opacity-100 motion-safe:translate-y-0"
                        : "pointer-events-none opacity-0 motion-safe:-translate-y-3"
                }`}
            >
                <ul className="flex items-center justify-center gap-2">
                    {NAV_SECTIONS.map((section) => {
                        const isActive = pastHero && activeId === section.id;
                        return (
                            <li key={section.id}>
                                <a
                                    href={`#${section.id}`}
                                    onClick={(e) => handleNavClick(e, section.id)}
                                    tabIndex={pastHero ? 0 : -1}
                                    aria-current={isActive ? "location" : undefined}
                                    className={`focus-ring flex min-h-8 items-center justify-center px-2.5 py-1 font-mc text-[11px] leading-none font-bold tracking-[0.08em] uppercase ${
                                        isActive
                                            ? "mc-nav-sign-active mc-glow-cyan text-white"
                                            : "mc-nav-sign mc-shadow-wood text-[#efe2cf] hover:text-[#ffffa0]"
                                    }`}
                                >
                                    {section.label}
                                </a>
                            </li>
                        );
                    })}
                </ul>
            </nav>
            */}

            {/* persistent bottom anchor */}
            <footer className="pointer-events-none fixed inset-x-0 bottom-0 z-30 [@media(max-height:30rem)]:absolute bg-linear-to-t from-[#080a0e]/92 via-[#0b0d12]/55 to-transparent px-4 pt-6 pb-3 sm:px-6 sm:pb-4">
                {/*
                <div
                    aria-hidden={!isEndScreen}
                    className={`grid transition-[grid-template-rows,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-opacity ${
                        isEndScreen ? "pointer-events-auto grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0"
                    }`}
                >
                    <div className="overflow-hidden">
                        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-white/12 pb-2.5 sm:mb-3 sm:pb-3">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 sm:gap-x-5">
                                <span className="font-mono text-[10px] font-semibold tracking-[0.2em] text-white/55 uppercase">
                                    Partnered by
                                </span>
                                <ul className="flex flex-wrap items-center gap-4 sm:gap-5">
                                    {PARTNERS.map((partner) => (
                                        <li key={partner.name}>
                                            <a
                                                href={partner.href}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                tabIndex={isEndScreen ? 0 : -1}
                                                className="focus-ring block rounded-sm opacity-85 transition-opacity hover:opacity-100"
                                            >
                                                <Image
                                                    src={partner.src}
                                                    alt={partner.name}
                                                    width={partner.width}
                                                    height={partner.height}
                                                    unoptimized
                                                    className="h-4.5 w-auto sm:h-6"
                                                />
                                                <span className="sr-only"> (opens in a new tab)</span>
                                            </a>
                                        </li>
                                    ))}
                                </ul>
                            </div>

                            <ul className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[10px] font-medium text-white/60 sm:gap-x-4 sm:text-[11px]">
                                <li>
                                    <a
                                        href={DISCORD_URL}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        tabIndex={isEndScreen ? 0 : -1}
                                        className="focus-ring rounded-sm transition-colors hover:text-white"
                                    >
                                        Discord
                                        <span className="sr-only"> (opens in a new tab)</span>
                                    </a>
                                </li>
                                <li>
                                    <a
                                        href={YOUTUBE_URL}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        tabIndex={isEndScreen ? 0 : -1}
                                        className="focus-ring rounded-sm transition-colors hover:text-white"
                                    >
                                        YouTube
                                        <span className="sr-only"> (opens in a new tab)</span>
                                    </a>
                                </li>
                                {LEGAL_LINKS.map((link) => (
                                    <li key={link.href}>
                                        <a
                                            href={link.href}
                                            tabIndex={isEndScreen ? 0 : -1}
                                            className="focus-ring rounded-sm transition-colors hover:text-white"
                                        >
                                            {link.label}
                                        </a>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </div>
                </div>
                */}

                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <a
                        href={`#${HOME_ID}`}
                        onClick={(e) => handleNavClick(e, HOME_ID)}
                        className="pointer-events-auto focus-ring flex select-none items-center gap-2 rounded-sm transition-opacity hover:opacity-90 sm:gap-2.5"
                        aria-label="Back to top"
                    >
                        <svg
                            viewBox="0 0 821 786"
                            fill="currentColor"
                            className="size-6 shrink-0 text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.5)] sm:size-7"
                            aria-hidden="true"
                        >
                            <path d="M339.125 261.937C341.977 270.746 352.015 274.888 360.211 270.636L804.011 40.4393C815.427 34.5176 826.182 49.393 817.038 58.4578L414.651 457.373C409.328 462.65 408.708 471.064 413.198 477.071L629.613 766.583C636.563 775.881 626.253 789.341 615.417 785.244C548.267 759.857 434.815 721.462 376.873 702.058C356.131 695.112 343.886 673.616 346.647 651.837C355.714 580.306 361.701 429.84 259.317 394.121C201.088 373.807 167.637 381.607 148.42 397.117C136.172 407.003 101.85 410.08 94.8771 395.94L1.22598 206.007C-3.86475 195.683 7.94116 185.253 17.4923 191.637L131.415 267.78C139.658 273.289 150.863 269.378 153.924 259.921L235.532 7.78086C238.889 -2.59359 253.507 -2.59363 256.865 7.78082L339.125 261.937Z" />
                        </svg>
                        <div className="flex flex-col text-left leading-none tracking-tight">
                            <span className="text-[12px] font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] sm:text-[13px]">
                                Seraph
                            </span>
                            <span className="text-[10px] font-medium text-white/90 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] sm:text-[11px]">
                                Interactive
                            </span>
                        </div>
                    </a>
                    <p className="select-none text-[9.5px] leading-tight font-normal tracking-wide text-white/65 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)] sm:text-[11px]">
                        Copyright 2026, Project Stairway, Seraph Interactive - All rights Reserved.
                    </p>
                </div>
            </footer>
        </>
    );
}
