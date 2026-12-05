import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./Support/TestApplication.js";

describe("external API foundation", () => {
    let context: TestContext;

    beforeAll(async () => {
        context = await createTestContext();
    });

    afterAll(async () => {
        await context.close();
    });

    it("rejects requests without credentials", async () => {
        const response = await context.application.inject({ method: "GET", url: "/external/v1/whoami" });
        expect(response.statusCode).toBe(401);
        expect(response.headers["www-authenticate"]).toContain("Bearer");
    });

    it("rejects an unknown API key and both credentials at once", async () => {
        const integration = await context.createIntegration();
        const bad = await context.application.inject({
            method: "GET",
            url: "/external/v1/whoami",
            headers: { "x-api-key": "stw_live_AAAAAAAA_" + "A".repeat(43) }
        });
        expect(bad.statusCode).toBe(401);
        const both = await context.application.inject({
            method: "GET",
            url: "/external/v1/whoami",
            headers: { ...integration.headers, authorization: "Bearer abc" }
        });
        expect(both.statusCode).toBe(400);
    });

    it("rejects API keys used from a disallowed address", async () => {
        const integration = await context.createIntegration({ cidrs: ["203.0.113.0/24"] });
        const response = await context.application.inject({
            method: "GET",
            url: "/external/v1/whoami",
            headers: integration.headers,
            remoteAddress: "198.51.100.7"
        });
        expect(response.statusCode).toBe(401);
    });

    it("does not treat first-party user tokens as external credentials", async () => {
        const user = await context.createUser("admin" as never);
        const response = await context.application.inject({ method: "GET", url: "/external/v1/whoami", headers: user.headers });
        expect(response.statusCode).toBe(401);
    });

    it("authenticates a valid API key", async () => {
        const integration = await context.createIntegration();
        const response = await context.application.inject({ method: "GET", url: "/external/v1/whoami", headers: integration.headers });
        expect(response.statusCode).toBe(200);
        expect(response.json<{ data: { credential: string } }>().data.credential).toBe("api_key");
    });

    it("serves the public Scalar reference and its specification", async () => {
        const page = await context.application.inject({ method: "GET", url: "/external/docs" });
        expect(page.statusCode).toBe(200);
        expect(page.headers["content-type"]).toContain("text/html");
        expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
        expect(page.body).toContain("/external/openapi.yaml");
        const script = await context.application.inject({ method: "GET", url: "/external/docs/scalar.js" });
        expect(script.statusCode).toBe(200);
        expect(script.headers["content-type"]).toContain("javascript");
        const spec = await context.application.inject({ method: "GET", url: "/external/openapi.yaml" });
        expect(spec.statusCode).toBe(200);
        expect(spec.body).toContain("openapi: 3.1.0");
    });
});
