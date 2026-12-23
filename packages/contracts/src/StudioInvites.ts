import { z } from "zod";
import { ScreenplayRole } from "./Enums.js";
import { timestampSchema, uuidSchema } from "./Http.js";

export enum StudioInviteStatus {
    Pending = "pending",
    Accepted = "accepted"
}

export const studioInviteIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u, "must be a studio invite identifier");

const inviteText = (maximum: number): z.ZodString => z.string().trim().min(1).max(maximum);

export const studioInviteSchema = z
    .object({
        id: studioInviteIdSchema,
        targetId: z.string(),
        discordId: z.string(),
        username: z.string(),
        avatarUrl: z.string().nullable(),
        invitedBy: z.string(),
        invitedAt: timestampSchema,
        role: z.enum(ScreenplayRole),
        status: z.enum(StudioInviteStatus),
        acceptedAt: timestampSchema.nullable(),
        scriptId: uuidSchema.nullable(),
        scriptTitle: z.string().nullable()
    })
    .meta({ id: "StudioInvite" });

export const saveStudioInviteSchema = z
    .object({
        targetId: inviteText(100),
        discordId: inviteText(100),
        username: inviteText(100),
        avatarUrl: z.string().trim().max(512).nullable().default(null),
        invitedBy: inviteText(100),
        invitedAt: timestampSchema.optional(),
        role: z.enum(ScreenplayRole).default(ScreenplayRole.Editor),
        status: z.enum(StudioInviteStatus).default(StudioInviteStatus.Pending),
        acceptedAt: timestampSchema.nullable().default(null),
        scriptId: uuidSchema.nullable().default(null),
        scriptTitle: z.string().trim().max(200).nullable().default(null)
    })
    .meta({ id: "SaveStudioInvite" });

export const importStudioInvitesSchema = z
    .object({
        invites: z.array(saveStudioInviteSchema.extend({ id: studioInviteIdSchema })).max(1000)
    })
    .meta({ id: "ImportStudioInvites" });

export const studioInviteImportResultSchema = z
    .object({
        imported: z.number().int(),
        skipped: z.array(z.object({ id: studioInviteIdSchema, reason: z.string() }))
    })
    .meta({ id: "StudioInviteImportResult" });

export const acceptStudioInviteSchema = z
    .object({
        userId: inviteText(100).nullable().default(null),
        discordId: inviteText(100).nullable().default(null)
    })
    .meta({ id: "AcceptStudioInvite" });

export const removeStudioInviteSchema = z
    .object({
        target: inviteText(100),
        scriptId: uuidSchema.nullable().default(null),
        recipient: acceptStudioInviteSchema.optional()
    })
    .meta({ id: "RemoveStudioInvite" });

export type StudioInviteDto = z.infer<typeof studioInviteSchema>;
export type SaveStudioInviteDto = z.input<typeof saveStudioInviteSchema>;
export type ImportStudioInvitesDto = z.input<typeof importStudioInvitesSchema>;
export type StudioInviteImportResultDto = z.infer<typeof studioInviteImportResultSchema>;
export type AcceptStudioInviteDto = z.input<typeof acceptStudioInviteSchema>;
export type RemoveStudioInviteDto = z.input<typeof removeStudioInviteSchema>;
