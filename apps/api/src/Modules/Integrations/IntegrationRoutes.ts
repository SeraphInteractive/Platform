import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { dataEnvelope, errorResponses, trimmedText, uuidSchema } from "../../Common/Http/Schemas.js";
import { currentUser, requireUser } from "../../Common/Security/Authorization.js";
import type { ServiceContainer } from "../../Composition/ServiceContainer.js";
import { maximumKeyLifetimeDays } from "./IntegrationService.js";

const scopeSchema = z.string().min(1).max(64);
const stringList = (maximum: number): z.ZodArray<z.ZodString> => z.array(z.string().min(1).max(2048)).max(maximum);

const jwkSchema = z.record(z.string(), z.unknown());
const jwksSchema = z.object({ keys: z.array(jwkSchema).min(1).max(10) }).strict();

const clientSchema = z.object({
    id: uuidSchema,
    clientId: z.string(),
    name: z.string(),
    kind: z.enum(["confidential", "public"]),
    ownerUserId: uuidSchema.nullable(),
    redirectUris: z.array(z.string()),
    allowedScopes: z.array(z.string()),
    allowedGrants: z.array(z.string()),
    jwks: z.object({ keys: z.array(jwkSchema) }).nullable(),
    hasSecret: z.boolean(),
    projectIds: z.array(uuidSchema),
    departmentIds: z.array(uuidSchema),
    isSandbox: z.boolean(),
    requireIfMatch: z.boolean(),
    revokedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string()
});

const keySchema = z.object({
    id: uuidSchema,
    clientId: uuidSchema,
    prefix: z.string(),
    label: z.string(),
    scopes: z.array(z.string()),
    cidrs: z.array(z.string()),
    expiresAt: z.string(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    createdAt: z.string()
});

const createClientBody = z
    .object({
        name: trimmedText(120),
        kind: z.enum(["confidential", "public"]).default("confidential"),
        redirectUris: stringList(10).default([]),
        allowedScopes: z.array(scopeSchema).max(16),
        allowedGrants: z.array(scopeSchema).max(3),
        jwks: jwksSchema.nullish(),
        projectIds: z.array(uuidSchema).max(100).default([]),
        departmentIds: z.array(uuidSchema).max(100).default([]),
        requireIfMatch: z.boolean().default(false),
        isSandbox: z.boolean().default(false)
    })
    .strict();

const updateClientBody = z
    .object({
        name: trimmedText(120).optional(),
        redirectUris: stringList(10).optional(),
        allowedScopes: z.array(scopeSchema).max(16).optional(),
        allowedGrants: z.array(scopeSchema).max(3).optional(),
        jwks: jwksSchema.nullable().optional(),
        projectIds: z.array(uuidSchema).max(100).optional(),
        departmentIds: z.array(uuidSchema).max(100).optional(),
        requireIfMatch: z.boolean().optional()
    })
    .strict();

const createKeyBody = z
    .object({
        label: trimmedText(80),
        scopes: z.array(scopeSchema).min(1).max(16),
        cidrs: z.array(z.string().min(1).max(64)).max(20).default([]),
        expiresInDays: z.number().int().min(1).max(maximumKeyLifetimeDays).optional()
    })
    .strict();

const rotateKeyBody = z
    .object({
        expiresInDays: z.number().int().min(1).max(maximumKeyLifetimeDays).optional(),
        graceHours: z.number().int().min(0).max(168).optional()
    })
    .strict();

const clientParams = z.object({ id: uuidSchema });
const keyParams = z.object({ id: uuidSchema, keyId: uuidSchema });

/** Admin and External Developer management of integration clients and API keys, mounted under /api/v1. */
export const integrationRoutes: FastifyPluginAsyncZod<{ services: ServiceContainer }> = async (application, { services }) => {
    const { integrationService } = services;
    const security = [{ bearer: [] }];
    const base = { preHandler: requireUser() };
    const audit = (request: Parameters<typeof currentUser>[0]): { request: typeof request; user: ReturnType<typeof currentUser> } => ({
        request,
        user: currentUser(request)
    });

    application.get(
        "/integrations/capabilities",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "What the caller may configure (scopes, grants, quotas).",
                security,
                response: {
                    200: dataEnvelope(
                        z.object({
                            mode: z.enum(["admin", "developer"]),
                            scopes: z.array(z.string()),
                            apiKeyScopes: z.array(z.string()),
                            grants: z.array(z.string()),
                            clientQuota: z.number().nullable(),
                            keyQuota: z.number().nullable(),
                            maximumKeyLifetimeDays: z.number()
                        })
                    ),
                    ...errorResponses
                }
            }
        },
        async (request) => ({ data: integrationService.capabilities(currentUser(request)) })
    );

    application.get(
        "/integrations/clients",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "List integration clients (all for admins, your own sandbox clients for external developers).",
                security,
                response: { 200: dataEnvelope(z.array(clientSchema)), ...errorResponses }
            }
        },
        async (request) => ({ data: await integrationService.listClients(currentUser(request)) })
    );

    application.post(
        "/integrations/clients",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Register an integration client. A generated client secret is returned once.",
                security,
                body: createClientBody,
                response: { 201: dataEnvelope(z.object({ client: clientSchema, clientSecret: z.string().nullable() })), ...errorResponses }
            }
        },
        async (request, reply) => {
            const result = await integrationService.createClient(currentUser(request), request.body, audit(request));
            return reply.status(201).send({ data: result });
        }
    );

    application.get(
        "/integrations/clients/:id",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Get an integration client.",
                security,
                params: clientParams,
                response: { 200: dataEnvelope(clientSchema), ...errorResponses }
            }
        },
        async (request) => ({ data: await integrationService.getClient(currentUser(request), request.params.id) })
    );

    application.patch(
        "/integrations/clients/:id",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Update an integration client.",
                security,
                params: clientParams,
                body: updateClientBody,
                response: { 200: dataEnvelope(clientSchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: await integrationService.updateClient(currentUser(request), request.params.id, request.body, audit(request))
        })
    );

    application.post(
        "/integrations/clients/:id/revoke",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Revoke a client together with its API keys and refresh tokens.",
                security,
                params: clientParams,
                response: { 200: dataEnvelope(clientSchema), ...errorResponses }
            }
        },
        async (request) => ({ data: await integrationService.revokeClient(currentUser(request), request.params.id, audit(request)) })
    );

    application.post(
        "/integrations/clients/:id/dismiss",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Dismiss a revoked client from the developer list.",
                security,
                params: clientParams,
                response: { 204: z.null(), ...errorResponses }
            }
        },
        async (request, reply) => {
            await integrationService.dismissClient(currentUser(request), request.params.id, audit(request));
            return reply.status(204).send(null);
        }
    );

    application.post(
        "/integrations/clients/:id/secret/rotate",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Replace the client secret. The new secret is returned once.",
                security,
                params: clientParams,
                response: { 200: dataEnvelope(z.object({ clientSecret: z.string() })), ...errorResponses }
            }
        },
        async (request) => ({
            data: { clientSecret: await integrationService.rotateSecret(currentUser(request), request.params.id, audit(request)) }
        })
    );

    application.get(
        "/integrations/clients/:id/keys",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "List API keys of a client (never the key material).",
                security,
                params: clientParams,
                response: { 200: dataEnvelope(z.array(keySchema)), ...errorResponses }
            }
        },
        async (request) => ({ data: await integrationService.listKeys(currentUser(request), request.params.id) })
    );

    application.post(
        "/integrations/clients/:id/keys",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Create an API key. The full key is returned once.",
                security,
                params: clientParams,
                body: createKeyBody,
                response: { 201: dataEnvelope(z.object({ key: keySchema, apiKey: z.string() })), ...errorResponses }
            }
        },
        async (request, reply) => {
            const result = await integrationService.createKey(currentUser(request), request.params.id, request.body, audit(request));
            return reply.status(201).send({ data: result });
        }
    );

    application.post(
        "/integrations/clients/:id/keys/:keyId/rotate",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Replace an API key; the old key keeps working for a grace period.",
                security,
                params: keyParams,
                body: rotateKeyBody,
                response: {
                    201: dataEnvelope(z.object({ key: keySchema, apiKey: z.string(), previousKeyExpiresAt: z.string() })),
                    ...errorResponses
                }
            }
        },
        async (request, reply) => {
            const result = await integrationService.rotateKey(
                currentUser(request),
                request.params.id,
                request.params.keyId,
                request.body,
                audit(request)
            );
            return reply.status(201).send({ data: result });
        }
    );

    application.post(
        "/integrations/clients/:id/keys/:keyId/revoke",
        {
            ...base,
            schema: {
                tags: ["Integrations"],
                summary: "Revoke an API key immediately.",
                security,
                params: keyParams,
                response: { 200: dataEnvelope(keySchema), ...errorResponses }
            }
        },
        async (request) => ({
            data: await integrationService.revokeKey(currentUser(request), request.params.id, request.params.keyId, audit(request))
        })
    );
};
