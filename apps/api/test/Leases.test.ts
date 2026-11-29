import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "../src/Domain/Roles.js";
import { MemoryKeyValueStore } from "../src/Infrastructure/Cache/MemoryKeyValueStore.js";
import { createTestContext, json, serviceToken, type TestContext } from "./Support/TestApplication.js";

describe("leases", () => {
    let context: TestContext;
    const service = { authorization: `Bearer ${serviceToken}` };

    beforeAll(async () => {
        context = await createTestContext();
    });

    afterAll(async () => {
        await context.close();
    });

    const acquire = (name: string, holder: string, ttlSeconds: number): Promise<LightMyRequestResponse> =>
        context.application.inject({
            method: "PUT",
            url: `/api/v1/internal/leases/${name}`,
            headers: service,
            payload: { holder, ttlSeconds }
        });

    const release = (name: string, holder: string): Promise<LightMyRequestResponse> =>
        context.application.inject({ method: "DELETE", url: `/api/v1/internal/leases/${name}`, headers: service, payload: { holder } });

    it("is reserved for the platform service", async () => {
        const user = await context.createUser(Role.Admin);
        const response = await context.application.inject({
            method: "PUT",
            url: "/api/v1/internal/leases/discord-bot",
            headers: user.headers,
            payload: { holder: "pod-a", ttlSeconds: 15 }
        });
        expect(response.statusCode).toBe(403);
    });

    it("grants a lease to one holder at a time and lets the holder renew", async () => {
        expect((await acquire("discord-bot", "pod-a", 15)).statusCode).toBe(200);
        expect((await acquire("discord-bot", "pod-b", 15)).statusCode).toBe(409);
        expect((await acquire("discord-bot", "pod-a", 15)).statusCode).toBe(200);
    });

    it("releases only for the current holder", async () => {
        expect(json<{ data: { released: boolean } }>(await release("discord-bot", "pod-b")).data.released).toBe(false);
        expect(json<{ data: { released: boolean } }>(await release("discord-bot", "pod-a")).data.released).toBe(true);
        expect((await acquire("discord-bot", "pod-b", 15)).statusCode).toBe(200);
    });

    it("clamps the lease duration", async () => {
        const response = await acquire("clamped", "pod-a", 100_000);
        expect(json<{ data: { ttlSeconds: number } }>(response).data.ttlSeconds).toBe(120);
        const short = await acquire("clamped", "pod-a", 1);
        expect(json<{ data: { ttlSeconds: number } }>(short).data.ttlSeconds).toBe(5);
    });

    it("rejects malformed lease names and holders", async () => {
        expect((await acquire("Bad Name", "pod-a", 15)).statusCode).toBe(400);
        expect((await acquire("discord-bot", "pod a", 15)).statusCode).toBe(400);
    });

    it("expires leases in the memory store", async () => {
        const store = new MemoryKeyValueStore();
        expect(await store.acquireLease("lease:test", "pod-a", 0)).toBe(true);
        expect(await store.acquireLease("lease:test", "pod-b", 10)).toBe(true);
        expect(await store.acquireLease("lease:test", "pod-a", 10)).toBe(false);
    });
});
