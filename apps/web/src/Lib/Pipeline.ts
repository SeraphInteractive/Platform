export interface PipelineStep {
    readonly id: string;
    readonly title: string;
    readonly description: string;
}

export interface PipelinePhase {
    readonly number: number;
    readonly title: string;
    readonly steps: readonly PipelineStep[];
}

export interface FlatPipelineStep extends PipelineStep {
    readonly index: number;
    readonly phaseNumber: number;
    readonly phaseTitle: string;
}

export const pipelinePhases: readonly PipelinePhase[] = [
    {
        number: 0,
        title: "Phase 0: Pre-Production",
        steps: [
            { id: "0.1", title: "Story Pitching", description: "Community submits story ideas and pitches." },
            { id: "0.2", title: "Story Vote", description: "Community votes on which story gets made." },
            { id: "0.3", title: "Script", description: "Writing the screenplay from the winning pitch." },
            { id: "0.4", title: "Script Lock", description: "Final script signed off and locked." }
        ]
    },
    {
        number: 1,
        title: "Phase 1: Animatic",
        steps: [
            { id: "1.1", title: "Art Style", description: "Community votes on the visual look." },
            { id: "1.2", title: "Models and Rigs", description: "Vote on main character models and rigs." },
            { id: "1.3", title: "3D Storyboarding", description: "Rough 3D camera framing and posing." },
            { id: "1.4", title: "Scratch Audio", description: "Temp voice lines and sound effects." },
            { id: "1.5", title: "Animatic Lock", description: "Timed storyboards and master shot list locked." }
        ]
    },
    {
        number: 2,
        title: "Phase 2: LookDev",
        steps: [
            { id: "2.1", title: "3D Modelling", description: "Building sets, props and environments." },
            { id: "2.2", title: "Rigging and Deformation", description: "Fast proxy rigs built for animators." },
            { id: "2.3", title: "Surfacing and Materials", description: "Textures, shaders and material library." },
            { id: "2.4", title: "Asset Registry", description: "All models and rigs approved for production." }
        ]
    },
    {
        number: 3,
        title: "Phase 3: Layout",
        steps: [
            { id: "3.1", title: "Rough Layout", description: "Blocking scenes and scale for animators." },
            { id: "3.2", title: "Set Dressing", description: "Adding foliage, terrain and background props." },
            { id: "3.3", title: "Final Layout", description: "Locked camera paths and shot framing." }
        ]
    },
    {
        number: 4,
        title: "Phase 4: Animation and Effects",
        steps: [
            { id: "4.1", title: "Grab-box", description: "Contributors claim open shots to animate." },
            { id: "4.2", title: "Character Animation", description: "Blocking, splining and polish on hero shots." },
            { id: "4.3", title: "Backgrounds", description: "Background crowds and looping cycles." },
            { id: "4.4", title: "Character FX", description: "Cloth and hair simulation." },
            { id: "4.5", title: "Visual FX", description: "Fire, smoke, water, magic and destruction sims." },
            { id: "4.6", title: "Matte Painting", description: "Painted skies and distant backdrops." }
        ]
    },
    {
        number: 5,
        title: "Phase 5: Lighting and Post",
        steps: [
            { id: "5.1", title: "Lighting", description: "Shot lighting for mood and continuity." },
            { id: "5.2", title: "Rendering", description: "Final EXR and PNG render passes." },
            { id: "5.3", title: "Compositing", description: "Combining render layers and colour grading." }
        ]
    },
    {
        number: 6,
        title: "Phase 6: Sound",
        steps: [
            { id: "6.1", title: "Voice Acting", description: "Final cast dialogue recordings." },
            { id: "6.2", title: "Sound Design and Foley", description: "Sound effects and ambience." },
            { id: "6.3", title: "Music", description: "Original film score." },
            { id: "6.4", title: "Mixdown", description: "Final surround audio mix." }
        ]
    },
    {
        number: 7,
        title: "Phase 7: Release",
        steps: [
            { id: "7.1", title: "Marketing", description: "Trailers and premiere promo." },
            { id: "7.2", title: "Release", description: "Premieres free for everyone on YouTube." }
        ]
    }
];

export const pipelineSteps: readonly FlatPipelineStep[] = pipelinePhases
    .flatMap((phase) => phase.steps.map((step) => ({ ...step, phaseNumber: phase.number, phaseTitle: phase.title })))
    .map((step, index) => ({ ...step, index }));

export function progressPercentFor(stepIndex: number): number {
    return Math.round(((stepIndex + 1) / pipelineSteps.length) * 100);
}
