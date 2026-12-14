import type { ComponentProps, ReactNode } from "react";

export type HeadingLevel = 2 | 3 | 4 | 5 | 6;

/** A heading whose level is chosen by where it sits, so the outline never skips a level (WCAG 1.3.1). */
export function Heading({ level, ...props }: { readonly level: HeadingLevel } & ComponentProps<"h2">): ReactNode {
    const Tag = `h${level}` as const;
    return <Tag {...props} />;
}
