export type AdvancementFrameKind = "task" | "goal" | "challenge";

export interface StepVisual {
    readonly icon: string;
    readonly itemLabel: string;
    readonly frame: AdvancementFrameKind;
}

export const rootVisual: StepVisual = {
    icon: "/roadmap/icons/stairway_stairs.png",
    itemLabel: "Warped Stairs",
    frame: "goal"
};

// hand-mapped per pipeline step in apps/web/src/Lib/Pipeline.ts
const STEP_VISUALS: Readonly<Record<string, StepVisual>> = {
    "0.1": { icon: "/roadmap/icons/feather.png", itemLabel: "Feather", frame: "task" },
    "0.2": { icon: "/roadmap/icons/paper.png", itemLabel: "Paper", frame: "task" },
    "0.3": { icon: "/roadmap/icons/writable_book.png", itemLabel: "Book and Quill", frame: "task" },
    "0.4": { icon: "/roadmap/icons/written_book.png", itemLabel: "Written Book", frame: "goal" },

    "1.1": { icon: "/roadmap/icons/brush.png", itemLabel: "Brush", frame: "task" },
    "1.2": { icon: "/roadmap/icons/armor_stand.png", itemLabel: "Armor Stand", frame: "task" },
    "1.3": { icon: "/roadmap/icons/filled_map.png", itemLabel: "Map", frame: "task" },
    "1.4": { icon: "/roadmap/icons/note_block.png", itemLabel: "Note Block", frame: "task" },
    "1.5": { icon: "/roadmap/icons/spyglass.png", itemLabel: "Spyglass", frame: "goal" },

    "2.1": { icon: "/roadmap/icons/crafting_table.png", itemLabel: "Crafting Table", frame: "task" },
    "2.2": { icon: "/roadmap/icons/smithing_table.png", itemLabel: "Smithing Table", frame: "task" },
    "2.3": { icon: "/roadmap/icons/loom.png", itemLabel: "Loom", frame: "task" },
    "2.4": { icon: "/roadmap/icons/bookshelf.png", itemLabel: "Bookshelf", frame: "goal" },

    "3.1": { icon: "/roadmap/icons/compass.png", itemLabel: "Compass", frame: "task" },
    "3.2": { icon: "/roadmap/icons/oak_sapling.png", itemLabel: "Oak Sapling", frame: "task" },
    "3.3": { icon: "/roadmap/icons/cartography_table.png", itemLabel: "Cartography Table", frame: "goal" },

    "4.1": { icon: "/roadmap/icons/cyan_bundle.png", itemLabel: "Cyan Bundle", frame: "goal" },
    "4.2": { icon: "/roadmap/icons/totem_of_undying.png", itemLabel: "Totem of Undying", frame: "task" },
    "4.3": { icon: "/roadmap/icons/minecart.png", itemLabel: "Minecart", frame: "task" },
    "4.4": { icon: "/roadmap/icons/elytra.png", itemLabel: "Elytra", frame: "task" },
    "4.5": { icon: "/roadmap/icons/blaze_powder.png", itemLabel: "Blaze Powder", frame: "task" },
    "4.6": { icon: "/roadmap/icons/painting.png", itemLabel: "Painting", frame: "task" },

    "5.1": { icon: "/roadmap/icons/soul_lantern.png", itemLabel: "Soul Lantern", frame: "task" },
    "5.2": { icon: "/roadmap/icons/redstone_lamp.png", itemLabel: "Redstone Lamp", frame: "task" },
    "5.3": { icon: "/roadmap/icons/amethyst_shard.png", itemLabel: "Amethyst Shard", frame: "goal" },

    "6.1": { icon: "/roadmap/icons/goat_horn.png", itemLabel: "Goat Horn", frame: "task" },
    "6.2": { icon: "/roadmap/icons/bell.png", itemLabel: "Bell", frame: "task" },
    "6.3": { icon: "/roadmap/icons/music_disc_otherside.png", itemLabel: "Music Disc", frame: "task" },
    "6.4": { icon: "/roadmap/icons/jukebox.png", itemLabel: "Jukebox", frame: "goal" },

    "7.1": { icon: "/roadmap/icons/firework_rocket.png", itemLabel: "Firework Rocket", frame: "goal" },
    "7.2": { icon: "/roadmap/icons/nether_star.png", itemLabel: "Nether Star", frame: "challenge" }
};

export function visualForStep(stepId: string): StepVisual {
    return STEP_VISUALS[stepId] ?? rootVisual;
}

export function frameSpritePath(kind: AdvancementFrameKind, obtained: boolean): string {
    const suffix = obtained ? "obtained" : "unobtained";
    return `/roadmap/frames/${kind}_frame_${suffix}.png`;
}
