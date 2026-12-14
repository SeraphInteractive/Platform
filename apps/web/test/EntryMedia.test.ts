import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EntryMedia } from "@/Features/Voting/EntryMedia";

const render = (props: Parameters<typeof EntryMedia>[0]): string => renderToStaticMarkup(createElement(EntryMedia, props));

describe("EntryMedia", () => {
    it("renders api media with its url", () => {
        expect(render({ url: "https://cdn.example.com/a.png", title: "Shot" })).toContain('src="https://cdn.example.com/a.png"');
        expect(render({ url: "https://cdn.example.com/a.mp4", title: "Shot" })).toContain("<video");
    });

    it("previews a picked file without putting any url in the markup", () => {
        const video = new File(["x"], "<img src=x onerror=alert(1)>.mp4", { type: "video/mp4" });
        const html = render({ url: "https://cdn.example.com/old.mp4", file: video, title: "Shot" });
        expect(html).toContain("<video");
        expect(html).not.toContain("src=");
        expect(html).not.toContain("onerror");

        const image = new File(["x"], "pick.png", { type: "image/png" });
        const imageHtml = render({ url: null, file: image, title: "Shot" });
        expect(imageHtml).toContain('<img alt="Shot"');
        expect(imageHtml).not.toContain("src=");
    });

    it("only loads captions from same-origin api paths", () => {
        const withCaptions = (captionsUrl: string): string => render({ url: "https://cdn.example.com/a.mp4", title: "Shot", captionsUrl });
        expect(withCaptions("/api/v1/rounds/r/entries/e/captions")).toContain('src="/api/v1/rounds/r/entries/e/captions"');
        expect(withCaptions("//evil.example/x.vtt")).not.toContain("<track");
        expect(withCaptions("/\\evil.example/x.vtt")).not.toContain("<track");
        expect(withCaptions("https://evil.example/x.vtt")).not.toContain("<track");
        expect(withCaptions("javascript:alert(1)")).not.toContain("<track");
    });

    it("adds a captions track for picked captions without a url in the markup", () => {
        const captions = new Blob(["WEBVTT\n"], { type: "text/vtt" });
        const html = render({ url: "https://cdn.example.com/a.mp4", title: "Shot", captionsFile: captions });
        expect(html).toContain('<track kind="captions"');
        expect(html.match(/<track[^>]*>/u)?.[0]).not.toContain("src=");
    });
});
