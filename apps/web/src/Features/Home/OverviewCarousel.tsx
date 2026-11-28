"use client";

import type { CSSProperties, ReactNode } from "react";

interface OverviewCarouselProps<T> {
    readonly items: readonly T[];
    readonly renderItem: (item: T, key: string, options: { readonly isClone: boolean; readonly isStatic: boolean }) => ReactNode;
}

const MIN_ITEMS_FOR_MARQUEE = 3;

export function OverviewCarousel<T>({ items, renderItem }: OverviewCarouselProps<T>): ReactNode {
    if (items.length === 0) {
        return null;
    }

    // avoid duplicating tiles on screen when fewer than 3 real items exist
    if (items.length < MIN_ITEMS_FOR_MARQUEE) {
        return (
            <div className={items.length === 1 ? "px-5" : "grid grid-cols-1 gap-3 px-5 sm:grid-cols-2"}>
                {items.map((item, idx) => renderItem(item, `static-${idx}`, { isClone: false, isStatic: true }))}
            </div>
        );
    }

    const durationSeconds = Math.max(22, items.length * 6);

    return (
        <div className="group/marquee relative w-full overflow-hidden py-1 [mask-image:linear-gradient(to_right,transparent,black_24px,black_calc(100%-24px),transparent)] motion-reduce:overflow-x-auto motion-reduce:[mask-image:none]">
            <div
                className="overview-marquee-track flex w-max motion-reduce:w-auto motion-reduce:px-5"
                style={{ "--marquee-duration": `${durationSeconds}s` } as CSSProperties}
            >
                <div className="flex shrink-0 gap-3 pr-3">
                    {items.map((item, idx) => renderItem(item, `a-${idx}`, { isClone: false, isStatic: false }))}
                </div>
                <div aria-hidden="true" className="flex shrink-0 gap-3 pr-3 motion-reduce:hidden">
                    {items.map((item, idx) => renderItem(item, `b-${idx}`, { isClone: true, isStatic: false }))}
                </div>
            </div>
        </div>
    );
}
