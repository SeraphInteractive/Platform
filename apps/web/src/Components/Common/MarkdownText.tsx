import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/Lib/Utils";

const allowedElements = ["p", "br", "strong", "em", "del", "code", "a", "ul", "ol", "li", "blockquote", "h1", "h2", "h3", "h4"];

const linkedComponents: Components = {
    a: ({ href, children }) => {
        const isInternal = href?.startsWith("/") === true && !href.startsWith("//");
        return isInternal ? (
            <a href={href}>{children}</a>
        ) : (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                {children}
            </a>
        );
    }
};

const plainLinkComponents: Components = {
    a: ({ children }) => <span className="underline underline-offset-4">{children}</span>
};

export function MarkdownText({
    children,
    className,
    compact = false,
    disableLinks = false
}: {
    readonly children: string;
    readonly className?: string;
    readonly compact?: boolean;
    readonly disableLinks?: boolean;
}): ReactNode {
    return (
        <div className={cn(compact ? "md-text md-text-compact" : "md-text", "min-w-0 break-words [overflow-wrap:anywhere]", className)}>
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                allowedElements={allowedElements}
                unwrapDisallowed
                components={disableLinks ? plainLinkComponents : linkedComponents}
            >
                {children}
            </ReactMarkdown>
        </div>
    );
}
