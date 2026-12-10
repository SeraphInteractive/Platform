import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { errorResponses } from "../../Common/Http/Schemas.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { externalPrincipalOf, requireScopes } from "./ExternalGuards.js";
import { cursorQuery, limitQuery, pageOf } from "./ExternalHttp.js";
import { pageInfoSchema, webhookDeliverySchema, webhookEventSchema, webhookSchema } from "./ExternalSchemas.js";

const tag = ["External webhooks"];
const createBody = z.strictObject({
    url: z.string().min(1).max(2048),
    events: z.array(webhookEventSchema).min(1).max(10)
});
const updateBody = z.strictObject({
    url: z.string().min(1).max(2048).optional(),
    events: z.array(webhookEventSchema).min(1).max(10).optional(),
    isActive: z.boolean().optional()
});
const idParams = z.object({ webhookId: z.uuid() });

/**
 * Webhook subscriptions for the calling integration. Managing them needs `tasks:read` (they only ever carry data the
 * integration can already read). The signing secret is returned once, on creation.
 */
export const webhookRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const webhooks = services.external.webhooks;
    application.addHook("preHandler", requireScopes("tasks:read"));

    application.post(
        "/webhooks",
        {
            schema: {
                tags: tag,
                summary: "Subscribe to events. The signing secret is shown once.",
                body: createBody,
                response: { 201: z.object({ data: webhookSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const created = await webhooks.create(principal.client, request.body);
            await services.externalAudit.record(principal, "webhook.create", request, { type: "webhook", id: created.id });
            void reply.status(201).header("Location", `/external/v1/webhooks/${created.id}`);
            return { data: created };
        }
    );

    application.get(
        "/webhooks",
        {
            schema: {
                tags: tag,
                summary: "List webhook subscriptions.",
                response: { 200: z.object({ data: z.array(webhookSchema) }), ...errorResponses }
            }
        },
        async (request) => ({ data: await webhooks.list(externalPrincipalOf(request).client) })
    );

    application.get(
        "/webhooks/:webhookId",
        {
            schema: {
                tags: tag,
                summary: "Get a webhook subscription.",
                params: idParams,
                response: { 200: z.object({ data: webhookSchema }), ...errorResponses }
            }
        },
        async (request) => ({ data: await webhooks.get(externalPrincipalOf(request).client, request.params.webhookId) })
    );

    application.patch(
        "/webhooks/:webhookId",
        {
            schema: {
                tags: tag,
                summary: "Change a webhook subscription (URL, events, enabled).",
                params: idParams,
                body: updateBody,
                response: { 200: z.object({ data: webhookSchema }), ...errorResponses }
            }
        },
        async (request) => {
            const principal = externalPrincipalOf(request);
            const updated = await webhooks.update(principal.client, request.params.webhookId, request.body);
            await services.externalAudit.record(principal, "webhook.update", request, { type: "webhook", id: updated.id });
            return { data: updated };
        }
    );

    application.delete(
        "/webhooks/:webhookId",
        { schema: { tags: tag, summary: "Delete a webhook subscription.", params: idParams } },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            await webhooks.delete(principal.client, request.params.webhookId);
            await services.externalAudit.record(principal, "webhook.delete", request, { type: "webhook", id: request.params.webhookId });
            return reply.status(204).send();
        }
    );

    application.get(
        "/webhooks/:webhookId/deliveries",
        {
            schema: {
                tags: tag,
                summary: "Delivery log, newest first.",
                params: idParams,
                querystring: z.object({ limit: limitQuery, cursor: cursorQuery }),
                response: { 200: z.object({ data: z.array(webhookDeliverySchema), page: pageInfoSchema }), ...errorResponses }
            }
        },
        async (request) => {
            const principal = externalPrincipalOf(request);
            const bind = `webhook-deliveries|${principal.principalKey}|${request.params.webhookId}`;
            const before =
                request.query.cursor === undefined
                    ? null
                    : (() => {
                          const [createdAt, id] = services.cursors.decode<[string, string]>(request.query.cursor, bind);
                          return { createdAt, id };
                      })();
            const { rows, keys } = await webhooks.deliveries(principal.client, request.params.webhookId, request.query.limit, before);
            const keyById = new Map(rows.map((row, index) => [row.id, keys[index] ?? ""]));
            const views = rows.map((row) => ({
                id: row.id,
                eventId: row.eventId,
                eventType: row.eventType,
                status: row.status,
                attempts: row.attempts,
                nextAttemptAt: row.status === "pending" ? row.nextAttemptAt.toISOString() : null,
                lastError: row.lastError,
                createdAt: row.createdAt.toISOString(),
                deliveredAt: row.deliveredAt?.toISOString() ?? null
            }));
            return pageOf(views, request.query.limit, (view) =>
                services.cursors.encode([keyById.get(view.id) ?? view.createdAt, view.id], bind)
            );
        }
    );
};
