import type { NotificationPerson } from "@platform/contracts";
import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    escapeMarkdown,
    MediaGalleryBuilder,
    MessageFlags,
    SeparatorBuilder,
    SeparatorSpacingSize,
    TextDisplayBuilder,
    type MessageActionRowComponentBuilder
} from "discord.js";
import { bannerAttachment, bannerGallery, wordmarkAttachment, wordmarkGallery } from "./Banner.js";

export enum Accent {
    Cyan = 0x2cd7f2,
    Violet = 0x7c3aed,
    Emerald = 0x22c55e,
    Amber = 0xf59e0b,
    Crimson = 0xef4444,
    Slate = 0x64748b
}

export type Block = string | SeparatorBuilder | MediaGalleryBuilder | ActionRowBuilder<MessageActionRowComponentBuilder>;

export type CardBlock = Block | null;

export type TopLevelComponent = ContainerBuilder | TextDisplayBuilder | ActionRowBuilder<MessageActionRowComponentBuilder>;

export interface V2Attachment {
    readonly attachment: Buffer;
    readonly name: string;
}

export interface V2Message {
    readonly flags: number;
    readonly components: TopLevelComponent[];
    readonly allowedMentions: { readonly parse: [] };
    readonly files?: readonly V2Attachment[];
    readonly withComponents?: boolean;
    readonly username?: string;
    readonly avatarURL?: string;
}

const textDisplayLimit = 4000;

const markdownEscapes = { heading: true, bulletedList: true, numberedList: true, maskedLink: true } as const;

const richMarkdownEscapes = {
    codeBlock: false,
    inlineCode: false,
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    spoiler: false,
    codeBlockContent: false,
    inlineCodeContent: false,
    escape: false,
    heading: true,
    bulletedList: false,
    numberedList: false,
    maskedLink: false
} as const;

export function text(content: string): TextDisplayBuilder {
    const trimmed = content.length > textDisplayLimit ? `${content.slice(0, textDisplayLimit - 3)}...` : content;
    return new TextDisplayBuilder().setContent(trimmed);
}

export function divider(): SeparatorBuilder {
    return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}

export function panel(accent: Accent | number | null, ...blocks: readonly Block[]): ContainerBuilder {
    const container = new ContainerBuilder();
    if (accent !== null) {
        container.setAccentColor(accent);
    }
    for (const block of blocks) {
        if (typeof block === "string") {
            if (block.length <= textDisplayLimit) {
                container.addTextDisplayComponents(text(block));
            } else {
                for (let i = 0; i < block.length; i += textDisplayLimit) {
                    container.addTextDisplayComponents(text(block.slice(i, i + textDisplayLimit)));
                }
            }
        } else if (block instanceof SeparatorBuilder) {
            container.addSeparatorComponents(block);
        } else if (block instanceof MediaGalleryBuilder) {
            container.addMediaGalleryComponents(block);
        } else {
            container.addActionRowComponents(block);
        }
    }
    return container;
}

export function message(...components: readonly TopLevelComponent[]): V2Message {
    return {
        flags: MessageFlags.IsComponentsV2,
        components: [...components],
        allowedMentions: { parse: [] },
        withComponents: true
    };
}

export function ephemeral(...components: readonly TopLevelComponent[]): V2Message {
    return {
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        components: [...components],
        allowedMentions: { parse: [] },
        withComponents: true
    };
}

export interface CardLink {
    readonly label: string;
    readonly url: string;
}

export type CardBannerMode = boolean | "compact" | "wordmark";

export interface CardOptions {
    readonly ephemeral?: boolean;
    readonly link?: CardLink;
    readonly actions?: readonly ButtonBuilder[];
    readonly banner?: CardBannerMode;
}

// merge consecutive text blocks so card layout stays compact inside one text display
function compactBlocks(items: readonly CardBlock[]): Block[] {
    const blocks: Block[] = [];
    for (const item of items) {
        if (item === null) {
            continue;
        }
        const previous = blocks.at(-1);
        if (typeof item === "string" && typeof previous === "string") {
            blocks[blocks.length - 1] = `${previous}\n${item}`;
        } else {
            blocks.push(item);
        }
    }
    return blocks;
}

export function brandedPanel(
    accent: Accent | number | null,
    items: readonly CardBlock[],
    options: Omit<CardOptions, "ephemeral"> = {}
): { readonly container: ContainerBuilder; readonly files: readonly V2Attachment[] } {
    const bannerMode = options.banner ?? "compact";
    const headerBlocks: Block[] = bannerMode === false ? [] : [bannerMode === "wordmark" ? wordmarkGallery() : bannerGallery(), divider()];
    const headerFiles: readonly V2Attachment[] =
        bannerMode === false ? [] : [bannerMode === "wordmark" ? wordmarkAttachment() : bannerAttachment()];

    const footerButtons: ButtonBuilder[] = [...(options.actions ?? [])];
    if (options.link !== undefined) {
        footerButtons.push(linkButton(options.link.label, options.link.url));
    }

    const bodyBlocks = compactBlocks(items);
    const fullBlocks: Block[] = [...headerBlocks, ...bodyBlocks];
    if (footerButtons.length > 0) {
        fullBlocks.push(divider());
        for (let i = 0; i < footerButtons.length; i += 5) {
            fullBlocks.push(buttons(...footerButtons.slice(i, i + 5)));
        }
    }

    return {
        container: panel(accent, ...fullBlocks),
        files: headerFiles
    };
}

export function card(accent: Accent | number | null, items: readonly CardBlock[], options: CardOptions = {}): V2Message {
    const { container, files } = brandedPanel(accent, items, options);
    return {
        flags: options.ephemeral ? MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral : MessageFlags.IsComponentsV2,
        components: [container],
        ...(files.length > 0 ? { files: [...files] } : {}),
        allowedMentions: { parse: [] },
        withComponents: true
    };
}

export function notice(content: string, accent: Accent | null = null): V2Message {
    return ephemeral(panel(accent, content));
}

export function buttons(...items: readonly ButtonBuilder[]): ActionRowBuilder<MessageActionRowComponentBuilder> {
    return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...items);
}

export function linkButton(label: string, url: string): ButtonBuilder {
    return new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);
}

export function actionButton(customId: string, label: string, style: ButtonStyle = ButtonStyle.Secondary, disabled = false): ButtonBuilder {
    return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setDisabled(disabled);
}

export function image(url: string, description?: string): MediaGalleryBuilder {
    return new MediaGalleryBuilder().addItems((item) => {
        item.setURL(url);
        if (description !== undefined) {
            item.setDescription(description.slice(0, 1024));
        }
        return item;
    });
}

export function plain(value: string, maximumLength = 256): string {
    const collapsed = value.replace(/[\r\n]+/gu, " ").trim();
    const shortened = collapsed.length > maximumLength ? `${collapsed.slice(0, maximumLength - 1)}…` : collapsed;
    return escapeMarkdown(shortened, markdownEscapes)
        .replace(/@/gu, "@​")
        .replace(/<(?=[@#:&])/gu, "<​");
}

export function quote(value: string, maximumLength = 1000): string {
    const shortened = value.length > maximumLength ? `${value.slice(0, maximumLength - 1)}…` : value;
    return shortened
        .split(/\r?\n/u)
        .map(
            (line) =>
                `> ${escapeMarkdown(line, markdownEscapes)
                    .replace(/@/gu, "@\u200b")
                    .replace(/<(?=[@#:&])/gu, "<\u200b")}`
        )
        .join("\n");
}

export function richMarkdown(value: string, maximumLength = 1500): string {
    const trimmed = value.trim();
    const shortened = trimmed.length > maximumLength ? `${trimmed.slice(0, maximumLength - 1)}…` : trimmed;
    return escapeMarkdown(shortened, richMarkdownEscapes)
        .replace(/@/gu, "@\u200b")
        .replace(/<(?=[@#:&])/gu, "<\u200b");
}

export function richQuote(value: string, maximumLength = 1000): string {
    const trimmed = value.trim();
    const shortened = trimmed.length > maximumLength ? `${trimmed.slice(0, maximumLength - 1)}…` : trimmed;
    return shortened
        .split(/\r?\n/u)
        .map((line) => `> ${richMarkdown(line, maximumLength)}`)
        .join("\n");
}

export function person(value: NotificationPerson, isMember?: boolean | ((id: string) => boolean)): string {
    if (value.discordId === null) {
        return plain(value.username, 64);
    }
    if (typeof isMember === "function") {
        return isMember(value.discordId) ? `<@${value.discordId}>` : plain(value.username, 64);
    }
    if (isMember === false) {
        return plain(value.username, 64);
    }
    return `<@${value.discordId}>`;
}

export function when(iso: string, style: "R" | "f" | "F" | "D" | "d" = "R"): string {
    return `<t:${Math.floor(new Date(iso).getTime() / 1000)}:${style}>`;
}

export function pluralize(count: number, singular: string, pluralForm = `${singular}s`): string {
    return `${count.toLocaleString("en-US")} ${count === 1 ? singular : pluralForm}`;
}

export function capitalize(value: string): string {
    return value.length === 0 ? value : `${value[0]?.toUpperCase() ?? ""}${value.slice(1)}`;
}

export function humanize(value: string): string {
    return capitalize(value.replace(/_/gu, " "));
}

export function truncate(value: string, maximumLength: number): string {
    const collapsed = value.replace(/[\r\n]+/gu, " ").trim();
    return collapsed.length > maximumLength ? `${collapsed.slice(0, maximumLength - 1)}…` : collapsed;
}

export function asEdit(payload: V2Message): {
    components: TopLevelComponent[];
    flags: MessageFlags.IsComponentsV2;
    allowedMentions: { parse: [] };
    files?: V2Attachment[];
} {
    return {
        components: payload.components,
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: payload.allowedMentions,
        ...(payload.files && payload.files.length > 0 ? { files: [...payload.files] } : {})
    };
}
