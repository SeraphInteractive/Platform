"use client";

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { getTabbableElements, restoreFocus } from "@/lib/a11y";

interface FocusTrapOptions {
    // called when escape is pressed inside the trapped container
    onEscape?: () => void;
    // element to focus first; defaults to [data-autofocus], then the first tabbable element
    initialFocus?: RefObject<HTMLElement | null>;
    // element to return focus to on close; defaults to the element focused before opening
    returnFocus?: RefObject<HTMLElement | null>;
    // when false the hook still traps tab but leaves focus where it is on close
    restoreOnClose?: boolean;
}

// keeps keyboard focus inside a modal container while it is active and returns it afterwards
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>, active: boolean, options: FocusTrapOptions = {}) {
    const optionsRef = useRef(options);
    useLayoutEffect(() => {
        optionsRef.current = options;
    });

    useEffect(() => {
        if (!active) return;
        const container = containerRef.current;
        if (!container) return;

        const previouslyFocused = document.activeElement;

        const focusInitial = () => {
            if (container.contains(document.activeElement) && document.activeElement !== container) return;
            const preferred = optionsRef.current.initialFocus?.current ?? container.querySelector<HTMLElement>("[data-autofocus]") ?? null;
            const target = preferred ?? getTabbableElements(container)[0] ?? container;
            target.focus({ preventScroll: true });
        };
        const frame = window.requestAnimationFrame(focusInitial);

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && optionsRef.current.onEscape) {
                event.preventDefault();
                event.stopPropagation();
                optionsRef.current.onEscape();
                return;
            }
            if (event.key !== "Tab") return;
            const tabbables = getTabbableElements(container);
            if (tabbables.length === 0) {
                event.preventDefault();
                container.focus();
                return;
            }
            const first = tabbables[0]!;
            const last = tabbables[tabbables.length - 1]!;
            const current = document.activeElement;
            if (event.shiftKey && (current === first || !container.contains(current))) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && (current === last || !container.contains(current))) {
                event.preventDefault();
                first.focus();
            }
            event.stopPropagation();
        };

        // pull focus back if it escapes the container, for example via a click on the backdrop
        const handleFocusIn = (event: FocusEvent) => {
            if (event.target instanceof Node && !container.contains(event.target)) {
                const target = event.target as Element;
                // allow nested dialogs (such as a confirmation) to take focus
                if (target.closest("[aria-modal='true']")) return;
                focusInitial();
            }
        };

        container.addEventListener("keydown", handleKeyDown);
        document.addEventListener("focusin", handleFocusIn);

        return () => {
            window.cancelAnimationFrame(frame);
            container.removeEventListener("keydown", handleKeyDown);
            document.removeEventListener("focusin", handleFocusIn);
            if (optionsRef.current.restoreOnClose === false) return;
            restoreFocus(optionsRef.current.returnFocus?.current ?? previouslyFocused);
        };
    }, [active, containerRef]);
}
