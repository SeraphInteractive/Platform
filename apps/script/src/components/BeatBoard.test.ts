import { afterEach, describe, expect, it, vi } from "vitest";
import {
    BEAT_BOARD_UPDATED_EVENT,
    applyRemoteBeatBoard,
    beatBoardStorageKey,
    loadBeatBoard,
    saveBeatBoard,
    type BeatColumn
} from "./BeatBoard";
import {
    SCRIPT_SYNC_TIMESTAMP_EVENT,
    ScriptApiClient,
    flushBeatBoardSync,
    isBeatBoardBusy,
    resetBeatBoardSyncState,
    scheduleBeatBoardSync
} from "@/lib/ScriptApiClient";

describe("BeatBoard storage helpers", () => {
    const originalWindow = globalThis.window;

    afterEach(() => {
        resetBeatBoardSyncState();
        vi.useRealTimers();
        vi.restoreAllMocks();
        if (originalWindow === undefined) {
            Reflect.deleteProperty(globalThis, "window");
        } else {
            Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
        }
    });

    function installMockStorage(initial: Record<string, string> = {}) {
        const store = new Map(Object.entries(initial));
        const dispatched: Array<{ type: string; detail: unknown }> = [];
        const mockWindow = {
            localStorage: {
                getItem: (key: string) => store.get(key) ?? null,
                setItem: (key: string, value: string) => {
                    store.set(key, value);
                }
            },
            dispatchEvent: (event: Event) => {
                dispatched.push({ type: event.type, detail: (event as CustomEvent).detail });
                return true;
            }
        };
        Object.defineProperty(globalThis, "window", { value: mockWindow, configurable: true });
        return { store, dispatched };
    }

    it("returns an empty board without placeholder acts when storage has no entry", () => {
        installMockStorage();
        expect(loadBeatBoard("script-1")).toEqual([]);
    });

    it("falls back to an empty list when stored data is invalid or non-array", () => {
        const key = beatBoardStorageKey("script-2");
        installMockStorage({ [key]: "{not valid json" });
        expect(loadBeatBoard("script-2")).toEqual([]);

        installMockStorage({ [key]: JSON.stringify({ title: "not an array" }) });
        expect(loadBeatBoard("script-2")).toEqual([]);
    });

    it("persists and reloads beat columns cleanly", () => {
        installMockStorage();
        const cols: BeatColumn[] = [
            {
                id: "act-1",
                title: "Act 1",
                cards: [{ id: "beat-1", title: "Opening", synopsis: "Intro beat" }]
            }
        ];
        saveBeatBoard("script-3", cols);
        expect(loadBeatBoard("script-3")).toEqual(cols);
    });

    it("applies changed remote beat boards and skips identical payloads", () => {
        const { dispatched } = installMockStorage();
        const cols: BeatColumn[] = [{ id: "act-1", title: "Act 1", cards: [] }];

        expect(applyRemoteBeatBoard("script-4", cols)).toBe(true);
        expect(loadBeatBoard("script-4")).toEqual(cols);
        expect(dispatched).toEqual([{ type: BEAT_BOARD_UPDATED_EVENT, detail: { scriptId: "script-4" } }]);

        dispatched.length = 0;
        expect(applyRemoteBeatBoard("script-4", cols)).toBe(false);
        expect(dispatched).toHaveLength(0);
    });

    it("debounces rapid beat board mutations, tracks busy window, and emits timestamp on flush", async () => {
        vi.useFakeTimers();
        const { dispatched } = installMockStorage();
        const updateSpy = vi.spyOn(ScriptApiClient, "updateScript").mockResolvedValue({
            updatedAt: "2026-12-27T15:00:00.000Z"
        } as any);

        const v1: BeatColumn[] = [{ id: "act-1", title: "Act 1", cards: [{ id: "b1", title: "Draft 1", synopsis: "" }] }];
        const v2: BeatColumn[] = [{ id: "act-1", title: "Act 1", cards: [{ id: "b1", title: "Draft 2", synopsis: "" }] }];

        scheduleBeatBoardSync("script-5", v1);
        scheduleBeatBoardSync("script-5", v2);
        expect(isBeatBoardBusy("script-5")).toBe(true);
        expect(updateSpy).not.toHaveBeenCalled();

        await flushBeatBoardSync("script-5");
        expect(updateSpy).toHaveBeenCalledTimes(1);
        expect(updateSpy).toHaveBeenCalledWith("script-5", { beatBoard: v2 });
        expect(dispatched).toContainEqual({
            type: SCRIPT_SYNC_TIMESTAMP_EVENT,
            detail: { scriptId: "script-5", updatedAt: "2026-12-27T15:00:00.000Z" }
        });

        await vi.advanceTimersByTimeAsync(2600);
        expect(isBeatBoardBusy("script-5")).toBe(false);
    });
});
