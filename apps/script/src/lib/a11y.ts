const TABBABLE_SELECTOR = [
    "a[href]",
    "button:not([disabled])",
    "input:not([disabled]):not([type='hidden'])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "[contenteditable='true']",
    "[tabindex]:not([tabindex='-1'])"
].join(",");

// returns the visible, keyboard reachable elements inside a container in dom order
export function getTabbableElements(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(
        (el) => !el.closest("[inert]") && el.getClientRects().length > 0
    );
}

// moves focus to an element if it is still in the document, otherwise to the main landmark
export function restoreFocus(target: Element | null | undefined) {
    if (typeof document === "undefined") return;
    if (target instanceof HTMLElement && target.isConnected && target.getClientRects().length > 0) {
        target.focus({ preventScroll: true });
        return;
    }
    document.getElementById("main")?.focus({ preventScroll: true });
}

// speaks a status message through the shared live regions rendered by the root layout
export function announce(message: string, politeness: "polite" | "assertive" = "polite") {
    if (typeof document === "undefined") return;
    const id = politeness === "assertive" ? "a11y-live-assertive" : "a11y-live-polite";
    let region = document.getElementById(id);
    if (!region) {
        region = document.createElement("div");
        region.id = id;
        region.className = "sr-only";
        region.setAttribute("role", politeness === "assertive" ? "alert" : "status");
        region.setAttribute("aria-live", politeness);
        region.setAttribute("aria-atomic", "true");
        document.body.appendChild(region);
    }
    const target = region;
    // clear first so that repeating the same message is announced again
    target.textContent = "";
    window.setTimeout(() => {
        target.textContent = message;
    }, 60);
}
