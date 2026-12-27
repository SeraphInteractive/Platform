// ported from OpenDraft (MIT, Copyright (c) 2026 Proteus Technologies)
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";

const WHITESPACE_IS_CONTENT = new Set(["general"]);

export function isBlankBlock(node: PMNode | null | undefined): boolean {
    if (!node || !node.isTextblock) return false;
    return WHITESPACE_IS_CONTENT.has(node.type.name) ? node.textContent.length === 0 : node.textContent.trim() === "";
}

export function previousSiblingBlock($from: ResolvedPos): PMNode | null {
    const depth = $from.depth;
    if (depth === 0) return null;
    const index = $from.index(depth - 1);
    if (index === 0) return null;
    return $from.node(depth - 1).child(index - 1);
}

// never fall back to schema default (sceneHeading) when creating a blank line
export function blankLineTypeFor(currentType: string): string {
    if (currentType === "general") return currentType;
    return "action";
}
