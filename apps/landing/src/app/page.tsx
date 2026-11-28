"use client";

import Image from "next/image";
import type { ReactNode } from "react";
import { DISCORD_URL } from "./content";
// import type { MouseEvent } from "react";
// import { ApplyInfographic, GoalInfographic, PipelineInfographic, RegisterInfographic } from "./infographics";
import { useStage } from "./stage";

interface StageSlideProps {
    readonly index: number;
    readonly id: string;
    readonly labelledBy: string;
    readonly className?: string;
    readonly children: ReactNode;
}

function StageSlide({ index, id, labelledBy, className = "", children }: StageSlideProps): ReactNode {
    const { activeIndex } = useStage();
    const isActive = index === activeIndex;
    const isAbove = index < activeIndex;

    return (
        <section
            id={id}
            aria-labelledby={labelledBy}
            aria-hidden={!isActive}
            inert={!isActive}
            className={`absolute inset-0 transition-[opacity,transform] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-opacity motion-reduce:duration-300 ${
                isActive
                    ? "pointer-events-auto z-10 translate-y-0 opacity-100"
                    : isAbove
                      ? "pointer-events-none z-0 opacity-0 motion-safe:-translate-y-8"
                      : "pointer-events-none z-0 opacity-0 motion-safe:translate-y-8"
            } ${className}`}
        >
            {children}
        </section>
    );
}

export default function LandingPage(): ReactNode {
    /*
    const { activeIndex, goTo } = useStage();

    const handleLearnMore = (event: MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        goTo(1);
    };
    */

    return (
        <main id="main" tabIndex={-1} className="relative isolate z-10 h-dvh w-full overflow-hidden outline-none">
            {/* 0: home */}
            <StageSlide index={0} id="home" labelledBy="home-heading" className="flex flex-col items-center">
                {/* optical center in the upper sky mist above the stairway horizon */}
                <div className="flex h-[51dvh] w-full items-end justify-center px-5 pb-1 sm:px-8">
                    <div className="w-full max-w-[840px] text-center">
                        <h1 id="home-heading">
                            <Image
                                src="/brand/title.png"
                                alt="Project Stairway"
                                width={2021}
                                height={203}
                                priority
                                fetchPriority="high"
                                unoptimized
                                className="mx-auto h-auto w-full drop-shadow-[0_6px_22px_rgba(11,13,18,0.45)]"
                            />
                        </h1>
                    </div>
                </div>

                {/* borderless slate ink fades softly into the bright cloud mist */}
                <div className="flex w-full justify-center px-4 pt-2.5 sm:px-8 sm:pt-3">
                    <p className="whitespace-nowrap bg-linear-to-b from-[#0e2138]/82 to-[#2a4c70]/68 bg-clip-text text-center text-[clamp(7.2px,2.15vw,13px)] font-semibold tracking-[0.12em] text-transparent uppercase drop-shadow-[0_0_12px_rgba(235,244,252,0.75)] sm:tracking-[0.28em]">
                        A Community Centered Independent Motion Picture
                    </p>
                </div>

                <div className="flex flex-1 items-end justify-center px-4 pb-24 sm:pb-12">
                    <div className="flex flex-wrap items-center justify-center gap-3">
                        <button
                            type="button"
                            aria-disabled="true"
                            onClick={(event) => event.preventDefault()}
                            className="focus-ring mc-btn-secondary inline-flex min-h-11 items-center justify-center px-5 py-1.5 font-mc text-xs leading-none font-bold tracking-[0.16em] uppercase select-none"
                        >
                            COMING SOON!
                        </button>
                        <a
                            href={DISCORD_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="focus-ring mc-btn-primary inline-flex min-h-11 items-center justify-center gap-2 px-5 py-1.5 font-mc text-xs leading-none font-bold tracking-[0.16em] uppercase select-none"
                        >
                            <svg viewBox="0 0 24 24" fill="currentColor" className="size-4 shrink-0" aria-hidden="true">
                                <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
                            </svg>
                            <span>Discord</span>
                            <span className="sr-only"> (opens in a new tab)</span>
                        </a>
                    </div>
                </div>
            </StageSlide>

            {/* 1: goal - visual diagram along left cliff leaving sakura arch open */}
            {/*
            <StageSlide index={1} id="goal" labelledBy="goal-heading" className="flex items-center">
                <div
                    data-section-scroll="true"
                    className="max-h-dvh w-full overflow-y-auto px-5 pt-16 pb-24 sm:px-8 md:py-20 md:pr-56 md:pl-12 lg:pl-16"
                >
                    <div className="max-w-md space-y-6 sm:space-y-8">
                        <h2 id="goal-heading">
                            <img
                                src="/headings/goal.svg"
                                alt="Goal"
                                width={2048}
                                height={613}
                                draggable={false}
                                className="h-10 w-auto drop-shadow-[0_6px_16px_rgba(11,13,18,0.75)] sm:h-12"
                            />
                        </h2>

                        <GoalInfographic active={activeIndex === 1} />
                    </div>
                </div>
            </StageSlide>
            */}

            {/* 2: pipeline - top-left heading + bottom horizon advancement diagram framing the windmill */}
            {/*
            <StageSlide index={2} id="pipeline" labelledBy="pipeline-heading" className="flex">
                <div
                    data-section-scroll="true"
                    className="flex max-h-dvh w-full flex-col justify-between overflow-y-auto px-5 pt-20 pb-24 sm:px-8 md:pt-14 md:pr-56 md:pb-24 md:pl-12 lg:pr-60 lg:pl-16"
                >
                    <h2 id="pipeline-heading">
                        <img
                            src="/headings/pipeline.svg"
                            alt="Pipeline"
                            width={2048}
                            height={343}
                            draggable={false}
                            className="h-8 w-auto drop-shadow-[0_6px_16px_rgba(11,13,18,0.75)] sm:h-10"
                        />
                    </h2>

                    <div className="my-auto py-6 md:my-0 md:max-w-[94%] md:py-0 xl:max-w-[90%]">
                        <PipelineInfographic active={activeIndex === 2} />
                    </div>
                </div>
            </StageSlide>
            */}

            {/* 3: register - identity unlock diagram framed inside dark left cavern wall */}
            {/*
            <StageSlide index={3} id="register" labelledBy="register-heading" className="flex items-center">
                <div
                    data-section-scroll="true"
                    className="max-h-dvh w-full overflow-y-auto px-5 pt-16 pb-24 sm:px-8 md:py-20 md:pr-56 md:pl-10 lg:pl-14"
                >
                    <div className="max-w-sm space-y-6 sm:space-y-8">
                        <h2 id="register-heading">
                            <img
                                src="/headings/register.svg"
                                alt="Register"
                                width={2048}
                                height={329}
                                draggable={false}
                                className="h-8 w-auto drop-shadow-[0_6px_16px_rgba(11,13,18,0.75)] sm:h-10"
                            />
                        </h2>

                        <RegisterInfographic active={activeIndex === 3} />
                    </div>
                </div>
            </StageSlide>
            */}

            {/* 4: apply - grounded in darker foreground shadow below skylight burst & clear of reactor golem */}
            {/*
            <StageSlide index={4} id="apply" labelledBy="apply-heading" className="flex items-center md:items-end">
                <div
                    data-section-scroll="true"
                    className="max-h-dvh w-full overflow-y-auto px-5 pt-20 pb-36 sm:px-8 md:pt-14 md:pr-56 md:pb-38 md:pl-12 lg:pl-16"
                >
                    <div className="max-w-3xl space-y-6 sm:space-y-7">
                        <h2 id="apply-heading">
                            <img
                                src="/headings/apply.svg"
                                alt="Apply"
                                width={2048}
                                height={502}
                                draggable={false}
                                className="h-9 w-auto drop-shadow-[0_6px_16px_rgba(11,13,18,0.75)] sm:h-11"
                            />
                        </h2>

                        <ApplyInfographic active={activeIndex === 4} />
                    </div>
                </div>
            </StageSlide>
            */}
        </main>
    );
}
