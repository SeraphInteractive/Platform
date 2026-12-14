import {
    acceptStudioInviteSchema,
    importStudioInvitesSchema,
    removeStudioInviteSchema,
    saveStudioInviteSchema,
    studioInviteIdSchema,
    studioInviteImportResultSchema,
    studioInviteSchema
} from "@platform/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { dataEnvelope, errorResponses, uuidSchema } from "../../Common/Http/Schemas.js";
import { requireService } from "../../Common/Security/Authorization.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { toStudioInviteInput, toStudioInviteRecipient } from "./StudioInvitesService.js";

const recipientText = z.string().trim().min(1).max(100);

export const studioInvitesRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { studioInvitesService } = services;
    const security = [{ bearer: [] }];
    const service = requireService();
    const tags = ["Studio invites"];

    application.get(
        "/studio-invites",
        {
            preHandler: service,
            schema: {
                tags,
                summary: "Studio invites, optionally scoped to a screenplay including studio-wide invites.",
                security,
                querystring: z.object({ scriptId: uuidSchema.optional() }),
                response: { 200: dataEnvelope(z.array(studioInviteSchema)), ...errorResponses }
            }
        },
        async (request) => ({ data: await studioInvitesService.list(request.query.scriptId ?? null) })
    );

    application.get(
        "/studio-invites/for-user",
        {
            preHandler: service,
            schema: {
                tags,
                summary: "Studio invites addressed to a platform user or Discord account.",
                security,
                querystring: z.object({ userId: recipientText.optional(), discordId: recipientText.optional() }),
                response: { 200: dataEnvelope(z.array(studioInviteSchema)), ...errorResponses }
            }
        },
        async (request) => ({ data: await studioInvitesService.listForRecipient(toStudioInviteRecipient(request.query)) })
    );

    application.put(
        "/studio-invites/:id",
        {
            preHandler: service,
            schema: {
                tags,
                summary: "Save a studio invite, replacing earlier invites for the same recipient and screenplay.",
                security,
                params: z.object({ id: studioInviteIdSchema }),
                body: saveStudioInviteSchema,
                response: { 200: dataEnvelope(studioInviteSchema), ...errorResponses }
            }
        },
        async (request) => ({ data: await studioInvitesService.save(request.params.id, toStudioInviteInput(request.body)) })
    );

    application.post(
        "/studio-invites/:id/accept",
        {
            preHandler: service,
            schema: {
                tags,
                summary: "Accept a studio invite on behalf of its recipient.",
                security,
                params: z.object({ id: studioInviteIdSchema }),
                body: acceptStudioInviteSchema,
                response: { 200: dataEnvelope(studioInviteSchema), ...errorResponses }
            }
        },
        async (request) => ({ data: await studioInvitesService.accept(request.params.id, toStudioInviteRecipient(request.body)) })
    );

    application.delete(
        "/studio-invites",
        {
            preHandler: service,
            schema: {
                tags,
                summary: "Remove studio invites by invite id, target or Discord id, optionally scoped to a screenplay or recipient.",
                security,
                body: removeStudioInviteSchema,
                response: { 200: dataEnvelope(z.object({ removed: z.boolean() })), ...errorResponses }
            }
        },
        async (request) => ({ data: { removed: await studioInvitesService.remove(request.body) } })
    );

    application.post(
        "/studio-invites/import",
        {
            preHandler: service,
            schema: {
                tags,
                summary: "Idempotently import studio invites by id.",
                security,
                body: importStudioInvitesSchema,
                response: { 200: dataEnvelope(studioInviteImportResultSchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: await studioInvitesService.import(
                request.body.invites.map((invite) => ({ ...toStudioInviteInput(invite), id: invite.id }))
            )
        })
    );
};
