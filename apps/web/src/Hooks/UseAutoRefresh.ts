"use client";

import { useSyncExternalStore } from "react";

const storageKey = "auto-refresh";
const listeners = new Set<() => void>();
let fallback = true;

function read(): boolean {
    try {
        return window.localStorage.getItem(storageKey) !== "off";
    } catch {
        return fallback;
    }
}

function subscribe(onChange: () => void): () => void {
    listeners.add(onChange);
    window.addEventListener("storage", onChange);
    return () => {
        listeners.delete(onChange);
        window.removeEventListener("storage", onChange);
    };
}

export function setAutoRefresh(enabled: boolean): void {
    fallback = enabled;
    try {
        window.localStorage.setItem(storageKey, enabled ? "on" : "off");
    } catch {
        // Private mode: the choice lasts until the page reloads.
    }
    for (const listener of listeners) {
        listener();
    }
}

/** Whether lists may refresh on their own. One choice for the whole site, remembered between visits (WCAG 2.2.2). */
export function useAutoRefreshEnabled(): boolean {
    return useSyncExternalStore(subscribe, read, () => true);
}

/** A React Query `refetchInterval` that stops while the user has paused auto-refresh. */
export function useAutoRefresh(intervalMs: number): number | false {
    return useAutoRefreshEnabled() ? intervalMs : false;
}
