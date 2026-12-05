import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { dataEnvelope, errorResponses } from "../../Common/Http/Schemas.js";
import { currentUser, requireUser } from "../../Common/Security/Authorization.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { OAuthError } from "./OidcErrors.js";
import type { ClientRequest } from "./OidcService.js";

const bearerPattern = /^Bearer ([A-Za-z0-9._~+/=-]{1,4096})$/iu;

function noStore(reply: FastifyReply): void {
    void reply.header("Cache-Control", "no-store").header("Pragma", "no-cache");
}

function sendOAuthError(reply: FastifyReply, error: OAuthError): FastifyReply {
    noStore(reply);
    for (const [name, value] of Object.entries(error.headers)) {
        void reply.header(name, value);
    }
    return reply.status(error.statusCode).send({ error: error.error, error_description: error.message });
}

/** Runs an OAuth endpoint action, turning {@link OAuthError} into an RFC 6749 JSON error. Other errors propagate. */
async function oauth(reply: FastifyReply, action: () => Promise<FastifyReply>): Promise<FastifyReply> {
    try {
        return await action();
    } catch (error: unknown) {
        if (error instanceof OAuthError) {
            return sendOAuthError(reply, error);
        }
        throw error;
    }
}

function formBody(request: FastifyRequest): Record<string, string> {
    const contentType = request.headers["content-type"] ?? "";
    if (!contentType.toLowerCase().startsWith("application/x-www-form-urlencoded")) {
        throw OAuthError.badRequest("invalid_request", "The request must use application/x-www-form-urlencoded.");
    }
    const body: unknown = request.body;
    if (typeof body !== "object" || body === null) {
        throw OAuthError.badRequest("invalid_request", "The request body is required.");
    }
    return Object.fromEntries(Object.entries(body).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function clientRequest(request: FastifyRequest): ClientRequest {
    return { authorization: request.headers.authorization, body: formBody(request), ip: request.ip };
}

function queryParameters(request: FastifyRequest): Record<string, string | undefined> {
    const result: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(request.query as Record<string, unknown>)) {
        if (typeof value !== "string") {
            throw OAuthError.badRequest("invalid_request", `The parameter ${name} must be sent exactly once.`);
        }
        result[name] = value;
    }
    return result;
}

/** Public OIDC endpoints, mounted at the API origin root: /.well-known/*, /oauth/authorize|token|revoke|introspect|userinfo. */
export const oidcRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { oidcService } = services;

    application.get("/.well-known/openid-configuration", { schema: { tags: ["OIDC"], hide: true } }, async (_request, reply) => {
        void reply.header("Cache-Control", "public, max-age=3600");
        return Promise.resolve(oidcService.discovery());
    });

    application.get("/.well-known/jwks.json", { schema: { tags: ["OIDC"], hide: true } }, async (_request, reply) => {
        void reply.header("Cache-Control", "public, max-age=300");
        return oidcService.jwks();
    });

    application.get("/oauth/authorize", { schema: { tags: ["OIDC"], hide: true } }, async (request, reply) =>
        oauth(reply, async () => {
            const location = await oidcService.authorize(queryParameters(request));
            noStore(reply);
            return reply.redirect(location, 302);
        })
    );

    application.post("/oauth/token", { schema: { tags: ["OIDC"], hide: true } }, async (request, reply) =>
        oauth(reply, async () => {
            const response = await oidcService.token(clientRequest(request));
            noStore(reply);
            return reply.send(response);
        })
    );

    application.post("/oauth/revoke", { schema: { tags: ["OIDC"], hide: true } }, async (request, reply) =>
        oauth(reply, async () => {
            await oidcService.revoke(clientRequest(request));
            noStore(reply);
            return reply.status(200).send({});
        })
    );

    application.post("/oauth/introspect", { schema: { tags: ["OIDC"], hide: true } }, async (request, reply) =>
        oauth(reply, async () => {
            const result = await oidcService.introspect(clientRequest(request));
            noStore(reply);
            return reply.send(result);
        })
    );

    const userInfo = async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> => {
        noStore(reply);
        const header = request.headers.authorization;
        const token = header === undefined ? undefined : bearerPattern.exec(header)?.[1];
        const claims = token === undefined ? null : await oidcService.userInfo(token);
        if (claims === null) {
            return reply
                .status(401)
                .header("WWW-Authenticate", token === undefined ? "Bearer" : 'Bearer error="invalid_token"')
                .send({ error: "invalid_token", error_description: "The access token is missing, invalid or lacks the openid scope." });
        }
        return reply.send(claims);
    };
    application.get("/oauth/userinfo", { schema: { tags: ["OIDC"], hide: true } }, userInfo);
    application.post("/oauth/userinfo", { schema: { tags: ["OIDC"], hide: true } }, userInfo);
};

const consentViewSchema = z.object({
    id: z.string(),
    client: z.object({ clientId: z.string(), name: z.string(), isSandbox: z.boolean() }),
    redirectHost: z.string(),
    scopes: z.array(z.object({ scope: z.string(), description: z.string() })),
    expiresAt: z.string()
});

/** Consent endpoints for logged-in web users, mounted under /api/v1 so the normal user bearer auth applies. */
export const oidcConsentRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { oidcService, integrationService } = services;
    const security = [{ bearer: [] }];
    const params = z.object({ id: z.string().min(1).max(128) });

    application.get(
        "/oauth/authorize/requests/:id",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["OIDC"],
                summary: "Describe a pending authorization request for the consent screen.",
                security,
                params,
                response: { 200: dataEnvelope(consentViewSchema), ...errorResponses }
            }
        },
        async (request) => ({ data: await oidcService.describeConsent(request.params.id, currentUser(request)) })
    );

    application.post(
        "/oauth/authorize/requests/:id",
        {
            preHandler: requireUser(),
            schema: {
                tags: ["OIDC"],
                summary: "Approve or deny a pending authorization request.",
                security,
                params,
                body: z.object({ decision: z.enum(["approve", "deny"]) }).strict(),
                response: { 200: dataEnvelope(z.object({ redirectUrl: z.string().url() })), ...errorResponses }
            }
        },
        async (request) => {
            const user = currentUser(request);
            const approve = request.body.decision === "approve";
            const result = await oidcService.decideConsent(request.params.id, user, approve);
            await integrationService.audit(
                { request, user },
                approve ? "oidc.consent.approved" : "oidc.consent.denied",
                result.clientRowId,
                {
                    type: "integration_client",
                    id: result.clientRowId
                }
            );
            return { data: { redirectUrl: result.redirectUrl } };
        }
    );
};
