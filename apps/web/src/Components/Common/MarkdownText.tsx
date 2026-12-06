import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/Lib/Utils";

const allowedElements = [
    "p",
    "br",
    "strong",
    "em",
    "del",
    "code",
    "pre",
    "a",
    "ul",
    "ol",
    "li",
    "blockquote",
    "h1",
    "h2",
    "h3",
    "h4",
    "hr"
];

interface MdastNode {
    type: string;
    value?: string;
    children?: MdastNode[];
}

// preserve single line breaks from plain textareas while keeping multi-paragraph and compact card layouts intact
function remarkSoftBreaks(): (tree: MdastNode) => void {
    const visit = (node: MdastNode): void => {
        if (!Array.isArray(node.children) || node.type === "code" || node.type === "inlineCode") {
            return;
        }
        const next: MdastNode[] = [];
        for (const child of node.children) {
            if (child.type === "text" && typeof child.value === "string" && child.value.includes("\n")) {
                const parts = child.value.split(/\r?\n/u);
                for (let i = 0; i < parts.length; i++) {
                    const part = parts[i];
                    if (part !== undefined && part.length > 0) {
                        next.push({ type: "text", value: part });
                    }
                    if (i < parts.length - 1) {
                        next.push({ type: "break" });
                    }
                }
            } else {
                visit(child);
                next.push(child);
            }
        }
        node.children = next;
    };
    return visit;
}

const linkComponent: Components["a"] = ({ href, children }) => {
    const isInternal = href?.startsWith("/") === true && !href.startsWith("//");
    return isInternal ? (
        <a href={href}>{children}</a>
    ) : (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow">
            {children}
        </a>
    );
};

const plainLinkComponent: Components["a"] = ({ children }) => <span className="underline underline-offset-4">{children}</span>;
const compactBreakComponent: Components["br"] = () => " ";

const linkedComponents: Components = { a: linkComponent };
const plainLinkComponents: Components = { a: plainLinkComponent };
const compactLinkedComponents: Components = { a: linkComponent, br: compactBreakComponent };
const compactPlainComponents: Components = { a: plainLinkComponent, br: compactBreakComponent };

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
    const hasLineClamp = className?.split(/\s+/u).some((token) => token.startsWith("line-clamp-")) ?? false;
    const components = compact
        ? disableLinks
            ? compactPlainComponents
            : compactLinkedComponents
        : disableLinks
          ? plainLinkComponents
          : linkedComponents;

    return (
        <div
            className={cn(
                compact ? "md-text md-text-compact" : "md-text",
                compact && !hasLineClamp && "line-clamp-2",
                "min-w-0 break-words [overflow-wrap:anywhere]",
                className
            )}
        >
            <ReactMarkdown
                remarkPlugins={compact ? [remarkGfm] : [remarkGfm, remarkSoftBreaks]}
                allowedElements={allowedElements}
                unwrapDisallowed
                components={components}
            >
                {children}
            </ReactMarkdown>
        </div>
    );
}
