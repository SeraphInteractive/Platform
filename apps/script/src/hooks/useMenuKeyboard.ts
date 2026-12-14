"use client";

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { restoreFocus } from "@/lib/a11y";

const ITEM_SELECTOR = "[role='menuitem'],[role='menuitemradio'],[role='menuitemcheckbox']";

// returns the enabled items that belong directly to a menu (not to a nested submenu)
export function getMenuItems(menu: HTMLElement): HTMLElement[] {
    return Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).filter(
        (item) => item.closest("[role='menu']") === menu && item.getAttribute("aria-disabled") !== "true" && !item.hasAttribute("disabled")
    );
}

// moves focus between the items of the menu that contains the event target
export function handleMenuArrowKeys(event: ReactKeyboardEvent | KeyboardEvent): boolean {
    const target = event.target as HTMLElement | null;
    const menu = target?.closest<HTMLElement>("[role='menu']");
    if (!menu) return false;
    const items = getMenuItems(menu);
    if (items.length === 0) return false;
    const index = items.indexOf(target as HTMLElement);

    let next: HTMLElement | undefined;
    if (event.key === "ArrowDown") next = items[(index + 1) % items.length];
    else if (event.key === "ArrowUp") next = items[(index - 1 + items.length) % items.length];
    else if (event.key === "Home" || event.key === "PageUp") next = items[0];
    else if (event.key === "End" || event.key === "PageDown") next = items[items.length - 1];
    else if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
        // type-ahead: jump to the next item starting with the typed character
        const char = event.key.toLowerCase();
        const ordered = [...items.slice(index + 1), ...items.slice(0, index + 1)];
        next = ordered.find((item) => (item.textContent || "").trim().toLowerCase().startsWith(char));
    }

    if (!next) return false;
    event.preventDefault();
    next.focus();
    return true;
}

interface MenuKeyboardOptions {
    onClose: () => void;
    triggerRef?: RefObject<HTMLElement | null>;
}

// wires an open dropdown menu for keyboard use: focus the first item, arrow keys, escape and tab close it,
// and focus returns to the trigger when it closes
export function useMenuKeyboard(menuRef: RefObject<HTMLElement | null>, open: boolean, options: MenuKeyboardOptions) {
    const optionsRef = useRef(options);
    useLayoutEffect(() => {
        optionsRef.current = options;
    });

    useEffect(() => {
        if (!open) return;
        const menu = menuRef.current;
        if (!menu) return;
        const previouslyFocused = document.activeElement;

        const frame = window.requestAnimationFrame(() => {
            if (menu.contains(document.activeElement)) return;
            const items = getMenuItems(menu);
            const checked = items.find((item) => item.getAttribute("aria-checked") === "true");
            (checked ?? items[0] ?? menu).focus({ preventScroll: true });
        });

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return;
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                optionsRef.current.onClose();
                restoreFocus(optionsRef.current.triggerRef?.current ?? previouslyFocused);
                return;
            }
            if (event.key === "Tab") {
                // let tab continue from the trigger so focus lands after the menu button
                restoreFocus(optionsRef.current.triggerRef?.current ?? previouslyFocused);
                optionsRef.current.onClose();
                return;
            }
            handleMenuArrowKeys(event);
        };

        menu.addEventListener("keydown", handleKeyDown);
        return () => {
            window.cancelAnimationFrame(frame);
            menu.removeEventListener("keydown", handleKeyDown);
            // when the focused item disappeared with the menu, send focus back to the trigger
            const active = document.activeElement;
            if (!active || active === document.body || !active.isConnected) {
                restoreFocus(optionsRef.current.triggerRef?.current ?? previouslyFocused);
            }
        };
    }, [open, menuRef]);
}
