import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MediaGalleryBuilder } from "discord.js";

export const bannerFileName = "stairway-banner.png";
export const bannerAttachmentUrl = `attachment://${bannerFileName}`;
export const wordmarkFileName = "stairway-wordmark.png";
export const wordmarkAttachmentUrl = `attachment://${wordmarkFileName}`;

export const bannerBuffer = readFileSync(fileURLToPath(new URL("../../resources/stairway-banner.png", import.meta.url)));
export const wordmarkBuffer = readFileSync(fileURLToPath(new URL("../../resources/stairway-wordmark.png", import.meta.url)));

export function bannerAttachment(): { readonly attachment: Buffer; readonly name: string } {
    return { attachment: bannerBuffer, name: bannerFileName };
}

export function bannerGallery(): MediaGalleryBuilder {
    return new MediaGalleryBuilder().addItems((item) => item.setURL(bannerAttachmentUrl));
}

export function wordmarkAttachment(): { readonly attachment: Buffer; readonly name: string } {
    return { attachment: wordmarkBuffer, name: wordmarkFileName };
}

export function wordmarkGallery(): MediaGalleryBuilder {
    return new MediaGalleryBuilder().addItems((item) => item.setURL(wordmarkAttachmentUrl));
}
