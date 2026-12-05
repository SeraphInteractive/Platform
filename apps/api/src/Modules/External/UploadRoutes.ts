import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { errorResponses } from "../../Common/Http/Schemas.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { externalPrincipalOf, requireScopes } from "./ExternalGuards.js";
import { runIdempotent, weakEtag } from "./ExternalHttp.js";
import { uploadSchema } from "./ExternalSchemas.js";

const tag = ["External previews"];
const createUploadBody = z.strictObject({
    fileName: z.string().min(1).max(255),
    // validated against the allow-list by the service so the API answers 422 UNSUPPORTED_MEDIA_TYPE
    contentType: z.string().min(1).max(127),
    sizeBytes: z.number().int().min(1).max(5_368_709_120),
    sha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/u)
        .optional(),
    taskId: z.uuid().optional()
});

/** Upload sessions: presigned PUT, completion with verification, status polling. */
export const uploadRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const uploads = services.external.uploads;
    application.addHook("preHandler", requireScopes("files:write"));

    application.post(
        "/uploads",
        {
            schema: {
                tags: tag,
                summary: "Start an upload session for a preview file.",
                body: createUploadBody,
                response: { 201: z.object({ data: uploadSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const body = await runIdempotent(services, request, reply, async () => {
                const upload = await uploads.create(principal, request.body);
                await services.externalAudit.record(principal, "upload.create", request, { type: "upload", id: upload.id });
                return { status: 201, body: { data: upload } };
            });
            void reply.header("Location", `/external/v1/uploads/${body.data.id}`);
            void reply.header("ETag", weakEtag(body.data.id));
            return body;
        }
    );

    application.get(
        "/uploads/:uploadId",
        {
            schema: {
                tags: tag,
                summary: "Get an upload session and its processing status.",
                params: z.object({ uploadId: z.uuid() }),
                response: { 200: z.object({ data: uploadSchema }), ...errorResponses }
            }
        },
        async (request) => ({ data: await uploads.get(externalPrincipalOf(request), request.params.uploadId) })
    );

    application.post(
        "/uploads/:uploadId/complete",
        {
            schema: {
                tags: tag,
                summary: "Tell Stairway the bytes were uploaded and start verification.",
                params: z.object({ uploadId: z.uuid() }),
                response: { 202: z.object({ data: uploadSchema }), ...errorResponses }
            }
        },
        async (request, reply) => {
            const principal = externalPrincipalOf(request);
            const upload = await uploads.complete(principal, request.params.uploadId);
            await services.externalAudit.record(principal, "upload.complete", request, { type: "upload", id: upload.id });
            void reply.status(202);
            return { data: upload };
        }
    );
};
