"use client";

import { useRef } from "react";

interface AutoFocusHandlers {
    readonly onOpenAutoFocus?: (event: Event) => void;
    readonly onCloseAutoFocus?: (event: Event) => void;
}

/**
 * Radix dialogs return focus to their trigger on close, but many of ours open from state with no trigger,
 * which drops focus to the page body. This remembers what had focus when the dialog opened and returns
 * focus there, falling back to Radix's own behaviour when that element has since gone (a closed menu item).
 */
export function useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus }: AutoFocusHandlers): Required<AutoFocusHandlers> {
    const returnTo = useRef<HTMLElement | null>(null);

    return {
        onOpenAutoFocus: (event) => {
            returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            onOpenAutoFocus?.(event);
        },
        onCloseAutoFocus: (event) => {
            onCloseAutoFocus?.(event);
            const target = returnTo.current;
            returnTo.current = null;
            if (event.defaultPrevented || !target?.isConnected || target === document.body) {
                return;
            }
            event.preventDefault();
            target.focus();
        }
    };
}
