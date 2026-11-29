export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://projectstairway.net";
export const APP_URL = "https://app.projectstairway.net";
export const DISCORD_URL = "https://discord.gg/WP7dhVzkaV";
export const DISCORD_GUILD_ID = "1558930698193207298";
export const DISCORD_WIDGET_URL = `https://discord.com/api/guilds/${DISCORD_GUILD_ID}/widget.json`;
export const YOUTUBE_URL = "https://www.youtube.com/@ProjectStairwayMovie";

export const SITE_TITLE = "Project Stairway";
export const SITE_OG_TITLE = "Vote on the Film or Join the Crew";
export const SITE_DESCRIPTION =
    "Shape a community Minecraft film in Blender. Vote on direction, apply to claim shots, earn credits, and watch free on YouTube.";

export type AdvancementFrameKind = "task" | "goal" | "challenge";

export interface SectionLink {
    readonly id: string;
    readonly label: string;
    readonly bgSrc: string;
    readonly scrimClass: string;
    readonly mobileBgSrc?: string;
    readonly objectClass?: string;
}

export interface InfographicStation {
    readonly id: string;
    readonly label: string;
    readonly tag: string;
    readonly info?: string;
    readonly frame: AdvancementFrameKind;
    readonly icon: string;
    readonly itemLabel: string;
}

export const SECTIONS: readonly SectionLink[] = [
    {
        id: "home",
        label: "Home",
        bgSrc: "/hero.webp",
        scrimClass: ""
    }
    /* hero-only hold: secondary sections temporarily commented out
    ,
    {
        id: "goal",
        label: "Goal",
        bgSrc: "/backgrounds/1.webp",
        scrimClass: "bg-linear-to-r from-[#0b0d12]/84 via-[#0b0d12]/42 to-transparent"
    },
    {
        id: "pipeline",
        label: "Pipeline",
        bgSrc: "/backgrounds/2.webp",
        scrimClass:
            "bg-linear-to-r from-[#0b0d12]/88 via-[#0b0d12]/62 to-[#0b0d12]/25 md:bg-linear-to-t md:from-[#0b0d12]/92 md:via-[#0b0d12]/20 md:to-[#0b0d12]/52",
        mobileBgSrc: "/backgrounds/cogi.webp"
    },
    {
        id: "register",
        label: "Register",
        bgSrc: "/backgrounds/3.webp",
        scrimClass: "bg-linear-to-r from-[#0b0d12]/60 via-transparent to-[#0b0d12]/35",
        objectClass: "object-[46%_center] md:object-center"
    },
    {
        id: "apply",
        label: "Apply",
        bgSrc: "/backgrounds/4.webp",
        scrimClass: "bg-linear-to-t from-[#0b0d12]/92 via-[#0b0d12]/42 to-[#0b0d12]/30",
        objectClass: "object-[82%_center] md:object-center"
    }
    */
];

export const GOAL_STATIONS: readonly InfographicStation[] = [
    {
        id: "blender",
        label: "Open Blender Film",
        tag: "Built in public",
        frame: "goal",
        icon: "/advancements/icons/painting.webp",
        itemLabel: "Painting"
    },
    {
        id: "votes",
        label: "Community Voted",
        tag: "Members steer story",
        frame: "task",
        icon: "/advancements/icons/written_book.webp",
        itemLabel: "Written Book"
    },
    {
        id: "youtube",
        label: "Free Release",
        tag: "YouTube + full credits",
        frame: "challenge",
        icon: "/advancements/icons/jukebox.webp",
        itemLabel: "Jukebox"
    }
];

export const PIPELINE_STATIONS: readonly InfographicStation[] = [
    {
        id: "vote",
        label: "Vote",
        tag: "Pick direction",
        info: "Members vote on story, rigs, and visual style.",
        frame: "task",
        icon: "/advancements/icons/writable_book.webp",
        itemLabel: "Book and Quill"
    },
    {
        id: "brief",
        label: "Grab Box",
        tag: "Supervisors split tasks",
        info: "Supervisors split approved scenes into grab-box tasks.",
        frame: "task",
        icon: "/advancements/icons/cyan_bundle.webp",
        itemLabel: "Cyan Bundle"
    },
    {
        id: "animate",
        label: "Animate",
        tag: ".blend + preview",
        info: "Claim a shot, animate in Blender, post preview.",
        frame: "task",
        icon: "/advancements/icons/armor_stand.webp",
        itemLabel: "Armor Stand"
    },
    {
        id: "edit",
        label: "Edit",
        tag: "Lighting, FX & sound",
        info: "Lighting, VFX, and audio polish each scene.",
        frame: "task",
        icon: "/advancements/icons/redstone_lamp.webp",
        itemLabel: "Redstone Lamp"
    },
    {
        id: "cut",
        label: "Master Cut",
        tag: "QA merged in",
        info: "Approved shots get checked and cut together.",
        frame: "goal",
        icon: "/advancements/icons/smithing_table.webp",
        itemLabel: "Smithing Table"
    },
    {
        id: "release",
        label: "Release",
        tag: "Free on YouTube",
        info: "Film premieres free with full crew credits.",
        frame: "challenge",
        icon: "/advancements/icons/firework_rocket.webp",
        itemLabel: "Firework Rocket"
    }
];

export const REGISTER_STATIONS: readonly InfographicStation[] = [
    {
        id: "discord",
        label: "Join Discord",
        tag: "Crew & channels",
        frame: "task",
        icon: "/advancements/icons/goat_horn.webp",
        itemLabel: "Goat Horn"
    },
    {
        id: "studio",
        label: "Studio Login",
        tag: "Connect at app",
        frame: "goal",
        icon: "/advancements/icons/stairway_stairs.webp",
        itemLabel: "Warped Stairs"
    },
    {
        id: "verify",
        label: "Verify + CLA",
        tag: "Unlocks voting",
        frame: "challenge",
        icon: "/advancements/icons/totem_of_undying.webp",
        itemLabel: "Totem of Undying"
    }
];

export const APPLY_STATIONS: readonly InfographicStation[] = [
    {
        id: "craft",
        label: "Pick Craft",
        tag: "5 departments",
        frame: "task",
        icon: "/advancements/icons/crafting_table.webp",
        itemLabel: "Crafting Table"
    },
    {
        id: "ticket",
        label: "Discord Ticket",
        tag: "Send portfolio",
        frame: "task",
        icon: "/advancements/icons/paper.webp",
        itemLabel: "Paper"
    },
    {
        id: "grant",
        label: "Lead Approval",
        tag: "Manual role grant",
        frame: "goal",
        icon: "/advancements/icons/amethyst_shard.webp",
        itemLabel: "Amethyst Shard"
    },
    {
        id: "contribute",
        label: "Contribute",
        tag: "And get credited",
        frame: "challenge",
        icon: "/advancements/icons/nether_star.webp",
        itemLabel: "Nether Star"
    }
];

export const PARTNERS: readonly {
    readonly name: string;
    readonly href: string;
    readonly src: string;
    readonly width: number;
    readonly height: number;
}[] = [
    { name: "Squared Media", href: "https://squaredmedia.org", src: "/partners/sqm.webp", width: 469, height: 186 },
    { name: "Prism Nodes", href: "https://prismnodes.com", src: "/partners/prismnodes.webp", width: 640, height: 190 }
];

export const LEGAL_LINKS: readonly { readonly label: string; readonly href: string }[] = [
    { label: "Terms", href: `${APP_URL}/legal/terms` },
    { label: "Privacy", href: `${APP_URL}/legal/privacy` },
    { label: "Acceptable use", href: `${APP_URL}/legal/acceptable-use` }
];
