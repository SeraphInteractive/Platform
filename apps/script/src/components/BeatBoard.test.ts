import { afterEach, describe, expect, it } from "vitest";
import { beatBoardStorageKey, loadBeatBoard, saveBeatBoard, type BeatColumn } from "./BeatBoard";

describe("BeatBoard storage helpers", () => {
    const originalWindow = globalThis.window;

    afterEach(() => {
        if (originalWindow === undefined) {
            Reflect.deleteProperty(globalThis, "window");
        } else {
            Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
        }
    });

    function installMockStorage(initial: Record<string, string> = {}) {
        const store = new Map(Object.entries(initial));
        const mockWindow = {
            localStorage: {
                getItem: (key: string) => store.get(key) ?? null,
                setItem: (key: string, value: string) => {
                    store.set(key, value);
                }
            }
        };
        Object.defineProperty(globalThis, "window", { value: mockWindow, configurable: true });
        return store;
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
});
