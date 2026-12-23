import { entrySchema, fieldRules } from "@platform/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { dataEnvelope, errorResponses, pageEnvelope, paginationQuerySchema, toIso, uuidSchema } from "../../Common/Http/Schemas.js";
import { actorOf, currentUser, optionalUser, requireParticipant, requireRole, requireUser } from "../../Common/Security/Authorization.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { EntryStatus } from "../../Domain/Enums.js";
import { Role } from "../../Domain/Roles.js";
import type { EntryRecord } from "../../Infrastructure/Database/Schema.js";
import { StorageBucket, type ObjectStorage } from "../../Infrastructure/Storage/ObjectStorage.js";
import { entryCaptionsPath, sendCaptions } from "../Uploads/CaptionsPolicy.js";
import { toUserSummary } from "../Users/UserPresenter.js";
import type { EntryWithAuthor } from "./EntriesService.js";

const roundParams = z.object({ roundId: uuidSchema });
const entryParams = z.object({ roundId: uuidSchema, entryId: uuidSchema });
const mediaKeySchema = z.string().max(255);

const pitchSchema = fieldRules.entryTitle;
const descriptionSchema = fieldRules.entryDescription;

export const entriesRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { entriesService, objectStorage } = services;
    const security = [{ bearer: [] }];
    const present = (entry: EntryWithAuthor | EntryRecord): z.infer<typeof entrySchema> => toEntryResponse(entry, objectStorage);

    application.get(
        "/rounds/:roundId/entries",
        {
            schema: {
                tags: ["Entries"],
                summary: "List entries. The public sees approved entries only; supervisors can filter by status.",
                params: roundParams,
                querystring: paginationQuerySchema.extend({ status: z.enum(EntryStatus).optional() }),
                response: { 200: pageEnvelope(entrySchema), ...errorResponses }
            }
        },
        async (request) => {
            const page = await entriesService.list(request.params.roundId, request.query, optionalUser(request));
            return { data: page.data.map(present), meta: page.meta };
        }
    );

    application.get(
        "/rounds/:roundId/entries/:entryId",
        {
            schema: {
                tags: ["Entries"],
                summary: "Get an entry.",
                params: entryParams,
                response: { 200: dataEnvelope(entrySchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: present(await entriesService.get(request.params.roundId, request.params.entryId, optionalUser(request)))
        })
    );

    application.get(
        "/rounds/:roundId/entries/:entryId/captions",
        {
            schema: {
                tags: ["Entries"],
                summary: "Get the WebVTT captions of an entry video. Visible to whoever can see the entry.",
                params: entryParams,
                produces: ["text/vtt"]
            }
        },
        async (request, reply) => {
            const { entry } = await entriesService.get(request.params.roundId, request.params.entryId, optionalUser(request));
            return sendCaptions(reply, objectStorage, StorageBucket.Media, entry.captionsKey);
        }
    );

    application.post(
        "/rounds/:roundId/entries",
        {
            preHandler: requireParticipant(Role.Member, services.documentsService),
            config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
            schema: {
                tags: ["Entries"],
                summary: "Propose an entry for an open ranked round. Non-admins get one active entry; admins can submit multiple.",
                security,
                params: roundParams,
                body: z.object({
                    title: pitchSchema,
                    description: descriptionSchema.default(null),
                    mediaKey: mediaKeySchema.nullable().default(null),
                    captionsKey: mediaKeySchema.nullable().default(null).describe("A WebVTT upload from /uploads/captions. Needs a video.")
                }),
                response: { 201: dataEnvelope(entrySchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            const entry = await entriesService.create(currentUser(request), request.params.roundId, request.body);
            return reply.status(201).send({ data: present(entry) });
        }
    );

    application.patch(
        "/rounds/:roundId/entries/:entryId",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["Entries"],
                summary: "Edit an entry (admins anytime before finalization; authors while the ranked round is open).",
                security,
                params: entryParams,
                body: z
                    .object({
                        title: pitchSchema.optional(),
                        description: descriptionSchema.optional(),
                        mediaKey: mediaKeySchema.nullable().optional(),
                        captionsKey: mediaKeySchema
                            .nullable()
                            .optional()
                            .describe("A WebVTT upload from /uploads/captions. Replacing the video without this drops the old captions.")
                    })
                    .refine((body) => Object.keys(body).length > 0, "at least one field is required"),
                response: { 200: dataEnvelope(entrySchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: present(await entriesService.update(actorOf(request), request.params.roundId, request.params.entryId, request.body))
        })
    );

    application.patch(
        "/rounds/:roundId/entries/:entryId/status",
        {
            preHandler: requireRole(Role.Supervisor),
            schema: {
                tags: ["Entries"],
                summary: "Review an entry.",
                security,
                params: entryParams,
                body: z.object({ status: z.enum(EntryStatus) }),
                response: { 200: dataEnvelope(entrySchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: present(
                await entriesService.setStatus(actorOf(request), request.params.roundId, request.params.entryId, request.body.status)
            )
        })
    );

    application.post(
        "/rounds/:roundId/entries/:entryId/reinstate",
        {
            preHandler: requireRole(Role.Admin),
            schema: {
                tags: ["Entries"],
                summary: "Lift a quarantine and approve the entry.",
                security,
                params: entryParams,
                response: { 200: dataEnvelope(entrySchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: present(await entriesService.reinstate(actorOf(request), request.params.roundId, request.params.entryId))
        })
    );

    application.post(
        "/rounds/:roundId/entries/:entryId/swap",
        {
            preHandler: requireRole(Role.Admin),
            schema: {
                tags: ["Entries"],
                summary: "Replace an approved ranked finalist during voting and restart voting from a clean slate.",
                security,
                params: entryParams,
                body: z.object({ replacementEntryId: uuidSchema }),
                response: { 200: dataEnvelope(entrySchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: present(
                await entriesService.swapFinalist(
                    actorOf(request),
                    request.params.roundId,
                    request.params.entryId,
                    request.body.replacementEntryId
                )
            )
        })
    );

    application.delete(
        "/rounds/:roundId/entries/:entryId",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["Entries"],
                summary: "Withdraw a pending entry while open, or delete an unvoted entry as admin.",
                security,
                params: entryParams,
                response: { 204: z.null().describe("Deleted"), ...errorResponses }
            }
        },
        async (request, reply) => {
            await entriesService.delete(actorOf(request), request.params.roundId, request.params.entryId);
            return reply.status(204).send(null);
        }
    );

    application.get(
        "/users/me/entries",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["Entries"],
                summary: "List all entries submitted by the authenticated user across rounds.",
                security,
                response: { 200: dataEnvelope(z.array(entrySchema)), ...errorResponses }
            }
        },
        async (request) => {
            const user = currentUser(request);
            const rows = await entriesService.listByAuthor(user.id);
            return { data: rows.map(present) };
        }
    );
};

export function toEntryResponse(item: EntryWithAuthor | EntryRecord, storage: ObjectStorage): z.infer<typeof entrySchema> {
    const entry = "entry" in item ? item.entry : item;
    const rawAuthor = "author" in item ? item.author : null;
    const hideAuthor = rawAuthor !== null && (rawAuthor.deletedAt !== null || rawAuthor.creditAnonymized);
    const author = rawAuthor !== null ? toUserSummary(rawAuthor, { respectCreditAnonymity: true }) : null;
    return {
        id: entry.id,
        roundId: entry.roundId,
        title: entry.title,
        description: entry.description,
        status: entry.status,
        isQuarantined: entry.isQuarantined,
        mediaUrl: entry.mediaKey === null ? null : storage.getPublicUrl(StorageBucket.Media, entry.mediaKey),
        captionsUrl: entry.captionsKey === null ? null : entryCaptionsPath(entry.roundId, entry.id),
        aiFlags: entry.aiFlags ?? [],
        submittedBy: hideAuthor ? null : entry.submittedBy,
        author,
        createdAt: toIso(entry.createdAt),
        updatedAt: toIso(entry.updatedAt)
    };
}
