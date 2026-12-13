export { PollType, RaidFlag, RaidSeverity, SeparationAction, SeparationStatus } from "@platform/scoring";

export enum Role {
    // Postgres enum order is append-only: add new values at the end.
    Voter = "voter",
    Contributor = "contributor",
    SeniorContributor = "senior_contributor",
    Supervisor = "supervisor",
    Admin = "admin",
    SuperAdmin = "super_admin",
    Member = "member",
    ExternalDeveloper = "external_developer"
}

export const roleLabels: Readonly<Record<Role, string>> = {
    [Role.Member]: "Member",
    [Role.ExternalDeveloper]: "External Developer",
    [Role.Voter]: "Voter",
    [Role.Contributor]: "Contributor",
    [Role.SeniorContributor]: "Senior Contributor",
    [Role.Supervisor]: "Supervisor",
    [Role.Admin]: "Admin",
    [Role.SuperAdmin]: "Super admin"
};

export const roleRanks: Readonly<Record<Role, number>> = Object.freeze({
    [Role.Member]: 0,
    [Role.ExternalDeveloper]: 0,
    [Role.Voter]: 1,
    [Role.Contributor]: 2,
    [Role.SeniorContributor]: 3,
    [Role.Supervisor]: 4,
    [Role.Admin]: 5,
    [Role.SuperAdmin]: 6
});

export function rankOfRole(role: Role): number {
    return roleRanks[role] ?? 0;
}

export function roleLabel(role: Role): string {
    return roleLabels[role] ?? role;
}

export enum Specialty {
    // Postgres enum order is append-only: add new values at the end.
    Animator = "animator",
    LayoutArtist = "layout_artist",
    Modeler3d = "3d_modeler",
    Rigger = "rigger",
    SurfaceTextureArtist = "surface_texture_artist",
    LightingArtist = "lighting_artist",
    VfxArtist = "vfx_artist",
    ConceptArtist = "concept_artist",
    Screenwriter = "screenwriter",
    VoiceActor = "voice_actor",
    SoundDesigner = "sound_designer",
    VideoEditor = "video_editor",
    GeneralContributor = "general_contributor",
    Producer = "producer",
    CreativeDirector = "creative_director",
    ProductionManager = "production_manager",
    TechnicalDirector = "technical_director",
    ArtDirector = "art_director",
    EditorialSupervisor = "editorial_supervisor",
    LayoutPrevisLead = "layout_previs_lead",
    ModellingSupervisor = "modelling_supervisor",
    RiggingSupervisor = "rigging_supervisor",
    SurfacingLookDevLead = "surfacing_lookdev_lead",
    AnimationSupervisor = "animation_supervisor",
    CfxVfxSupervisor = "cfx_vfx_supervisor",
    LightingCompositingSupervisor = "lighting_compositing_supervisor",
    SoundDirector = "sound_director",
    Voter = "voter",
    MediaTeam = "media_team",
    ModelingAndSurfacingLead = "modeling_and_surfacing_lead",
    LightingAndVfxLead = "lighting_and_vfx_lead",
    ModelingAndSurfacingSupervisor = "modeling_and_surfacing_supervisor",
    LayoutPrevisSupervisor = "layout_previs_supervisor",
    SoundSupervisor = "sound_supervisor"
}

export const maximumSpecialties = 2;
export const maximumTotalSpecialties = 3;

export enum ShotType {
    // postgres enum order is append-only
    Modelling3d = "3d_modelling",
    Rigging = "rigging",
    Animation = "animation",
    Vfx = "vfx",
    SurfaceTextureArt = "surface_texture_art",
    Lighting = "lighting",
    ConceptArt = "concept_art",
    VideoEditing = "video_editing",
    SoundDesign = "sound_design",
    VoiceActing = "voice_acting"
}

export enum DepartmentSlug {
    ArtAndWriting = "art-and-writing",
    Assets = "assets",
    Animation = "animation",
    LightingAndVfx = "lighting-and-vfx",
    PostProduction = "post-production"
}

export interface DepartmentDefinition {
    readonly slug: DepartmentSlug;
    readonly name: string;
    readonly supervisorSpecialties: readonly Specialty[];
    readonly contributorSpecialties: readonly Specialty[];
    readonly shotTypes: readonly ShotType[];
}

export const departmentDefinitions: readonly DepartmentDefinition[] = Object.freeze([
    {
        slug: DepartmentSlug.ArtAndWriting,
        name: "Art and Writing",
        supervisorSpecialties: [Specialty.ArtDirector],
        contributorSpecialties: [Specialty.ConceptArtist, Specialty.Screenwriter],
        shotTypes: [ShotType.ConceptArt]
    },
    {
        slug: DepartmentSlug.Assets,
        name: "Assets",
        supervisorSpecialties: [Specialty.ModelingAndSurfacingSupervisor, Specialty.RiggingSupervisor],
        contributorSpecialties: [Specialty.Modeler3d, Specialty.SurfaceTextureArtist, Specialty.Rigger],
        shotTypes: [ShotType.Modelling3d, ShotType.Rigging, ShotType.SurfaceTextureArt]
    },
    {
        slug: DepartmentSlug.Animation,
        name: "Animation",
        supervisorSpecialties: [Specialty.LayoutPrevisSupervisor, Specialty.AnimationSupervisor],
        contributorSpecialties: [Specialty.LayoutArtist, Specialty.Animator],
        shotTypes: [ShotType.Animation]
    },
    {
        slug: DepartmentSlug.LightingAndVfx,
        name: "Lighting and VFX",
        supervisorSpecialties: [Specialty.CfxVfxSupervisor, Specialty.LightingCompositingSupervisor],
        contributorSpecialties: [Specialty.LightingArtist, Specialty.VfxArtist],
        shotTypes: [ShotType.Lighting, ShotType.Vfx]
    },
    {
        slug: DepartmentSlug.PostProduction,
        name: "Post-Production",
        supervisorSpecialties: [Specialty.EditorialSupervisor, Specialty.SoundSupervisor],
        contributorSpecialties: [Specialty.VideoEditor, Specialty.SoundDesigner, Specialty.VoiceActor],
        shotTypes: [ShotType.VideoEditing, ShotType.SoundDesign, ShotType.VoiceActing]
    }
]);

export const shotTypeToDepartment: Readonly<Record<ShotType, DepartmentSlug>> = Object.freeze({
    [ShotType.ConceptArt]: DepartmentSlug.ArtAndWriting,
    [ShotType.Modelling3d]: DepartmentSlug.Assets,
    [ShotType.Rigging]: DepartmentSlug.Assets,
    [ShotType.SurfaceTextureArt]: DepartmentSlug.Assets,
    [ShotType.Animation]: DepartmentSlug.Animation,
    [ShotType.Lighting]: DepartmentSlug.LightingAndVfx,
    [ShotType.Vfx]: DepartmentSlug.LightingAndVfx,
    [ShotType.VideoEditing]: DepartmentSlug.PostProduction,
    [ShotType.SoundDesign]: DepartmentSlug.PostProduction,
    [ShotType.VoiceActing]: DepartmentSlug.PostProduction
});

export const grabBoxShotTypes: readonly ShotType[] = [
    ShotType.ConceptArt,
    ShotType.Modelling3d,
    ShotType.SurfaceTextureArt,
    ShotType.Rigging,
    ShotType.Animation,
    ShotType.Lighting,
    ShotType.Vfx
];

export const internalShotTypes: readonly ShotType[] = [ShotType.VideoEditing, ShotType.SoundDesign, ShotType.VoiceActing];

export function isGrabBoxShotType(shotType: ShotType): boolean {
    return grabBoxShotTypes.includes(shotType);
}

export const blenderShotTypes: readonly ShotType[] = [
    ShotType.Modelling3d,
    ShotType.Rigging,
    ShotType.SurfaceTextureArt,
    ShotType.Animation,
    ShotType.Lighting,
    ShotType.Vfx
];

export function isBlenderShotType(shotType: ShotType): boolean {
    return blenderShotTypes.includes(shotType);
}

export const shotTypeRequiredSpecialty: Readonly<Record<ShotType, Specialty>> = Object.freeze({
    [ShotType.ConceptArt]: Specialty.ConceptArtist,
    [ShotType.Modelling3d]: Specialty.Modeler3d,
    [ShotType.Rigging]: Specialty.Rigger,
    [ShotType.SurfaceTextureArt]: Specialty.SurfaceTextureArtist,
    [ShotType.Animation]: Specialty.Animator,
    [ShotType.Lighting]: Specialty.LightingArtist,
    [ShotType.Vfx]: Specialty.VfxArtist,
    [ShotType.VideoEditing]: Specialty.VideoEditor,
    [ShotType.SoundDesign]: Specialty.SoundDesigner,
    [ShotType.VoiceActing]: Specialty.VoiceActor
});

export const shotTypeRequiredSpecialties: Readonly<Record<ShotType, readonly Specialty[]>> = Object.freeze({
    [ShotType.ConceptArt]: [Specialty.ConceptArtist],
    [ShotType.Modelling3d]: [Specialty.Modeler3d],
    [ShotType.Rigging]: [Specialty.Rigger],
    [ShotType.SurfaceTextureArt]: [Specialty.SurfaceTextureArtist],
    [ShotType.Animation]: [Specialty.Animator, Specialty.LayoutArtist],
    [ShotType.Lighting]: [Specialty.LightingArtist],
    [ShotType.Vfx]: [Specialty.VfxArtist],
    [ShotType.VideoEditing]: [Specialty.VideoEditor],
    [ShotType.SoundDesign]: [Specialty.SoundDesigner],
    [ShotType.VoiceActing]: [Specialty.VoiceActor]
});

export const supervisorGrantableSpecialties: Readonly<Partial<Record<Specialty, readonly Specialty[]>>> = Object.freeze({
    [Specialty.ArtDirector]: [Specialty.ConceptArtist, Specialty.Screenwriter],
    [Specialty.ModelingAndSurfacingSupervisor]: [Specialty.Modeler3d, Specialty.SurfaceTextureArtist, Specialty.Rigger],
    [Specialty.RiggingSupervisor]: [Specialty.Modeler3d, Specialty.Rigger],
    [Specialty.LayoutPrevisSupervisor]: [Specialty.LayoutArtist],
    [Specialty.AnimationSupervisor]: [Specialty.Animator, Specialty.VoiceActor],
    [Specialty.CfxVfxSupervisor]: [Specialty.LightingArtist, Specialty.VfxArtist],
    [Specialty.LightingCompositingSupervisor]: [Specialty.LightingArtist, Specialty.VfxArtist],
    [Specialty.EditorialSupervisor]: [Specialty.VideoEditor],
    [Specialty.SoundSupervisor]: [Specialty.SoundDesigner, Specialty.VoiceActor]
});

export const initialTermsVersion = "2026-09-27";

export enum DocumentSlug {
    Guidelines = "guidelines",
    Rules = "rules",
    Terms = "terms",
    Privacy = "privacy",
    AcceptableUse = "acceptable-use",
    Cla = "cla"
}

export const legalDocumentSlugs: readonly DocumentSlug[] = [DocumentSlug.Terms, DocumentSlug.Privacy, DocumentSlug.AcceptableUse];

export const documentLimits = {
    sectionIdLength: 64,
    sections: 40,
    sectionHtmlLength: 100_000
} as const;

export const emailCodeLength = 6;

export const grabBoxContributorSpecialties: readonly Specialty[] = [
    Specialty.Animator,
    Specialty.LayoutArtist,
    Specialty.Modeler3d,
    Specialty.Rigger,
    Specialty.SurfaceTextureArtist,
    Specialty.LightingArtist,
    Specialty.VfxArtist,
    Specialty.ConceptArtist
];

export const internalContributorSpecialties: readonly Specialty[] = [
    Specialty.Screenwriter,
    Specialty.VoiceActor,
    Specialty.SoundDesigner,
    Specialty.VideoEditor
];

// internal crafts (screenwriter, video editor, sound designer, voice actor) are supervisor-granted, not self-selected
export const selfSelectableSpecialties: readonly Specialty[] = grabBoxContributorSpecialties;

export const contributorSpecialties: readonly Specialty[] = [...grabBoxContributorSpecialties, ...internalContributorSpecialties];

export const adminSpecialties: readonly Specialty[] = [
    Specialty.Producer,
    Specialty.CreativeDirector,
    Specialty.ProductionManager,
    Specialty.TechnicalDirector
];

export const supervisorSpecialties: readonly Specialty[] = [
    Specialty.ArtDirector,
    Specialty.ModelingAndSurfacingSupervisor,
    Specialty.RiggingSupervisor,
    Specialty.LayoutPrevisSupervisor,
    Specialty.AnimationSupervisor,
    Specialty.CfxVfxSupervisor,
    Specialty.LightingCompositingSupervisor,
    Specialty.EditorialSupervisor,
    Specialty.SoundSupervisor
];

export const exclusiveSpecialties: readonly Specialty[] = [...adminSpecialties, ...supervisorSpecialties];

export const teamSpecialties: readonly Specialty[] = [Specialty.MediaTeam];

export const assignableSpecialties: readonly Specialty[] = [
    ...adminSpecialties,
    ...supervisorSpecialties,
    ...teamSpecialties,
    ...contributorSpecialties
];

export const legacySpecialties: readonly Specialty[] = [
    Specialty.GeneralContributor,
    Specialty.LayoutPrevisLead,
    Specialty.ModellingSupervisor,
    Specialty.SurfacingLookDevLead,
    Specialty.SoundDirector,
    Specialty.ModelingAndSurfacingLead,
    Specialty.LightingAndVfxLead
];

export function allowedSpecialtiesForRole(role: Role): readonly Specialty[] {
    switch (role) {
        case Role.SuperAdmin:
        case Role.Admin:
            return [...adminSpecialties, ...teamSpecialties];
        case Role.Supervisor:
            return [...supervisorSpecialties, ...teamSpecialties];
        case Role.SeniorContributor:
        case Role.Contributor:
            return [...contributorSpecialties, ...teamSpecialties];
        case Role.Voter:
        case Role.Member:
        case Role.ExternalDeveloper:
            return [];
    }
}

const specialtyLabelOverrides: Readonly<Partial<Record<Specialty, string>>> = {
    [Specialty.ModelingAndSurfacingSupervisor]: "Modeling and Surfacing Supervisor",
    [Specialty.LayoutPrevisSupervisor]: "Layout / Previs Supervisor",
    [Specialty.CfxVfxSupervisor]: "CFX and VFX Supervisor",
    [Specialty.LightingCompositingSupervisor]: "Lighting and Compositing Supervisor",
    [Specialty.LightingAndVfxLead]: "Lighting and VFX Lead",
    [Specialty.ModelingAndSurfacingLead]: "Modeling and Surfacing Lead"
};

export function specialtyLabel(specialty: Specialty): string {
    const override = specialtyLabelOverrides[specialty];
    if (override !== undefined) {
        return override;
    }
    const words = specialty.split("_").map((word) => {
        if (word === "3d") {
            return "3D";
        }
        if (word === "cfx" || word === "vfx") {
            return word.toUpperCase();
        }
        return `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
    });
    return words.join(" ");
}

export enum RoundStatus {
    // Postgres enum order is append-only: add new values at the end.
    Draft = "draft",
    Open = "open",
    Voting = "voting",
    Finalized = "finalized",
    UnderReview = "under_review"
}

export enum EntryStatus {
    PendingReview = "pending_review",
    Approved = "approved",
    Rejected = "rejected",
    Flagged = "flagged"
}

export enum DifficultyTier {
    Easy = "easy",
    Medium = "medium",
    Hard = "hard",
    Complex = "complex"
}

export enum ShotStatus {
    Available = "available",
    Claimed = "claimed",
    Submitted = "submitted",
    Approved = "approved"
}

export enum TaskStatus {
    Available = "available",
    Claimed = "claimed",
    Retake = "retake",
    Submitted = "submitted",
    Approved = "approved"
}

export enum SubmissionStatus {
    PendingReview = "pending_review",
    RevisionRequested = "revision_requested",
    Approved = "approved"
}

export enum ReviewDecision {
    Approved = "approved",
    RevisionRequested = "revision_requested"
}

export enum DeliverableKind {
    Video = "video",
    Blend = "blend",
    Captions = "captions"
}

export enum PresenceStatus {
    Online = "online",
    Idle = "idle",
    DoNotDisturb = "dnd",
    Offline = "offline"
}

export enum MediaContentType {
    Png = "image/png",
    Jpeg = "image/jpeg",
    Gif = "image/gif",
    Webp = "image/webp",
    Mp4 = "video/mp4",
    Webm = "video/webm",
    QuickTime = "video/quicktime"
}

export const deliverableContentTypes: Readonly<Record<DeliverableKind, readonly string[]>> = {
    [DeliverableKind.Video]: ["video/mp4", "video/webm", "video/quicktime"],
    [DeliverableKind.Blend]: ["application/x-blender", "application/octet-stream"],
    [DeliverableKind.Captions]: ["text/vtt"]
};

export enum ClaStatus {
    // Postgres enum order is append-only: add new values at the end.
    PendingGuardian = "pending_guardian",
    Active = "active",
    GuardianRejected = "guardian_rejected",
    GuardianExpired = "guardian_expired",
    Superseded = "superseded",
    Revoked = "revoked"
}

export const openClaStatuses: readonly ClaStatus[] = [ClaStatus.PendingGuardian, ClaStatus.Active];

export enum ClaEventType {
    // Postgres enum order is append-only: add new values at the end.
    Signed = "signed",
    GuardianRequested = "guardian_requested",
    GuardianEmailResent = "guardian_email_resent",
    GuardianApproved = "guardian_approved",
    GuardianRejected = "guardian_rejected",
    GuardianExpired = "guardian_expired",
    Activated = "activated",
    Superseded = "superseded",
    Revoked = "revoked",
    ReceiptSent = "receipt_sent",
    PiiPurged = "pii_purged"
}

export enum ClaActorKind {
    // Postgres enum order is append-only: add new values at the end.
    Contributor = "contributor",
    Guardian = "guardian",
    Staff = "staff",
    System = "system"
}

export enum GuardianRelationship {
    Parent = "parent",
    LegalGuardian = "legal_guardian",
    Other = "other"
}

export enum GuardianDecision {
    Approve = "approve",
    Reject = "reject"
}

export enum ScreenplayRole {
    Editor = "editor",
    Viewer = "viewer"
}

export function enumValues<T extends Record<string, string>>(enumeration: T): [T[keyof T], ...T[keyof T][]] {
    return Object.values(enumeration) as [T[keyof T], ...T[keyof T][]];
}
