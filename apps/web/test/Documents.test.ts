import { describe, expect, it } from "vitest";
import { getSectionName, resolveSectionHeaderKey, type SectionHeaderKey } from "@/Features/Documents/DocumentLinks";

describe("document section header resolution", () => {
    it("resolves all 11 current charter section ids to their header assets", () => {
        const expected: readonly SectionHeaderKey[] = [
            "overview",
            "conduct",
            "server-rules",
            "licensing",
            "departments",
            "voting",
            "fair-play",
            "grab-box",
            "workspace",
            "pipeline",
            "credits"
        ];
        for (const id of expected) {
            expect(resolveSectionHeaderKey(id, id)).toBe(id);
        }
    });

    it("maps legacy verbose charter titles and aliases cleanly", () => {
        expect(getSectionName("Overview & Roles")).toBe("Overview");
        expect(getSectionName("3. Server Rules")).toBe("Server Rules");
        expect(getSectionName("7 - Fair Play")).toBe("Fair Play");

        expect(resolveSectionHeaderKey("legacy-overview", "Overview & Roles")).toBe("overview");
        expect(resolveSectionHeaderKey("legacy-fairplay", "Fair Play & Anti-Cheat Telemetry")).toBe("fair-play");
        expect(resolveSectionHeaderKey("rules", "Rules")).toBe("server-rules");
        expect(resolveSectionHeaderKey("grabbox", "Grabbox")).toBe("grab-box");
    });

    it("returns undefined for unknown custom sections so fallback text heading renders", () => {
        expect(resolveSectionHeaderKey("appendix", "Appendix A")).toBeUndefined();
    });
});
