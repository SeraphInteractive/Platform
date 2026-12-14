"use client";

import { Pause, Play } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/Lib/Utils";

interface TaskImageCarouselProps {
    readonly images: readonly string[];
    readonly alt?: string;
    readonly className?: string;
}

const autoCycleIntervalMs = 4_000;

export function TaskImageCarousel({ images, alt = "Task reference image", className }: TaskImageCarouselProps): ReactNode {
    const [activeIndex, setActiveIndex] = useState(0);
    const [isHovered, setIsHovered] = useState(false);
    const [hasFocus, setHasFocus] = useState(false);
    // WCAG 2.2.2: moving content needs a pause control; start paused when the user asks for reduced motion
    const [isStopped, setIsStopped] = useState(false);
    const isPaused = isStopped || isHovered || hasFocus;

    const count = images.length;

    useEffect(() => {
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            setIsStopped(true);
        }
    }, []);

    useEffect(() => {
        if (count <= 1 || isPaused) {
            return;
        }

        const timer = setInterval(() => {
            setActiveIndex((current) => (current + 1) % count);
        }, autoCycleIntervalMs);

        return () => clearInterval(timer);
    }, [count, isPaused]);

    if (count === 0) {
        return null;
    }

    if (count === 1) {
        return (
            <div className={cn("overflow-hidden rounded-lg border bg-muted/20", className)}>
                <div className="relative aspect-video w-full max-h-[420px] bg-black/40">
                    <img src={images[0]} alt={alt} className="size-full object-contain" loading="lazy" />
                </div>
            </div>
        );
    }

    return (
        <div
            role="group"
            aria-roledescription="carousel"
            aria-label={alt}
            className={cn("group relative overflow-hidden rounded-lg border bg-muted/20", className)}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            onTouchStart={() => setIsHovered(true)}
            onTouchEnd={() => setIsHovered(false)}
            onFocus={() => setHasFocus(true)}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                    setHasFocus(false);
                }
            }}
        >
            <div className="relative aspect-video w-full max-h-[420px] bg-black/40">
                {images.map((url, idx) => (
                    <div
                        key={url}
                        className={cn(
                            "absolute inset-0 size-full transition-opacity duration-500 ease-in-out motion-reduce:transition-none",
                            idx === activeIndex ? "opacity-100 z-10" : "opacity-0 pointer-events-none z-0"
                        )}
                        aria-hidden={idx !== activeIndex}
                    >
                        <img
                            src={url}
                            alt={`${alt} (${idx + 1}/${count})`}
                            className="size-full object-contain"
                            loading={idx === 0 ? "eager" : "lazy"}
                        />
                    </div>
                ))}
            </div>

            <div className="absolute bottom-2 left-0 right-0 z-20 flex items-center justify-center gap-0.5 px-2">
                <button
                    type="button"
                    onClick={() => setIsStopped((current) => !current)}
                    className="absolute left-2 grid size-7 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
                    aria-label={isStopped ? "Play slideshow" : "Pause slideshow"}
                >
                    {isStopped ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                </button>
                {images.map((_, idx) => (
                    <button
                        key={idx}
                        type="button"
                        onClick={() => setActiveIndex(idx)}
                        className="grid h-6 min-w-6 place-items-center px-1"
                        aria-label={`Go to slide ${idx + 1}`}
                        aria-current={idx === activeIndex ? "true" : undefined}
                    >
                        <span
                            className={cn(
                                "block h-1.5 rounded-full shadow-[0_0_0_1px_rgba(0,0,0,0.5)] transition-all duration-300 motion-reduce:transition-none",
                                idx === activeIndex ? "w-6 bg-white" : "w-1.5 bg-white/60 hover:bg-white/80"
                            )}
                        />
                    </button>
                ))}
            </div>
        </div>
    );
}
