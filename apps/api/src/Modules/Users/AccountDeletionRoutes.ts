import { accountDeletionResultSchema, accountDeletionStatusSchema, requestAccountDeletionSchema } from "@platform/contracts";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { dataEnvelope, errorResponses } from "../../Common/Http/Schemas.js";
import { currentUser, requireUser } from "../../Common/Security/Authorization.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { toUserResponse, userSchema } from "./UserPresenter.js";

export const accountDeletionRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { accountDeletionService } = services;
    const security = [{ bearer: [] }];
    const noStore = { "Cache-Control": "no-store" };

    application.get(
        "/users/me/deletion",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["Users"],
                summary: "Inspect your account deletion eligibility, impact, and scheduled deletion status.",
                security,
                response: { 200: dataEnvelope(accountDeletionStatusSchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            void reply.headers(noStore);
            return { data: await accountDeletionService.status(currentUser(request).id) };
        }
    );

    application.post(
        "/users/me/deletion",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["Users"],
                summary: "Schedule self-service account deletion with a 30-day recovery window.",
                security,
                body: requestAccountDeletionSchema,
                response: { 200: dataEnvelope(accountDeletionResultSchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            void reply.headers(noStore);
            return { data: await accountDeletionService.requestDeletion(currentUser(request).id, request.body) };
        }
    );

    application.post(
        "/users/me/deletion/cancel",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["Users"],
                summary: "Cancel scheduled account deletion within the 30-day grace period and restore your account.",
                security,
                response: { 200: dataEnvelope(userSchema), ...errorResponses }
            }
        },
        async (request, reply) => {
            void reply.headers(noStore);
            return { data: toUserResponse(await accountDeletionService.cancelDeletion(currentUser(request).id)) };
        }
    );
};
