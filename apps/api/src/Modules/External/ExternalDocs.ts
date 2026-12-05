import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyPluginAsync, FastifyReply } from "fastify";

const require = createRequire(import.meta.url);
const specPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "openapi", "external-v1.yaml");

const documentCsp = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'"
].join("; ");

const configuration = JSON.stringify({ url: "/external/openapi.yaml", withDefaultFonts: false, hideClientButton: true, theme: "default" });

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Stairway External API</title>
</head>
<body>
<script id="api-reference" data-configuration='${configuration}'></script>
<script src="/external/docs/scalar.js"></script>
</body>
</html>
`;

let scriptCache: Buffer | undefined;
let specCache: string | undefined;

async function loadScript(): Promise<Buffer> {
    scriptCache ??= await readFile(join(dirname(require.resolve("@scalar/api-reference")), "browser", "standalone.js"));
    return scriptCache;
}

async function loadSpecification(): Promise<string> {
    specCache ??= await readFile(specPath, "utf8");
    return specCache;
}

function cacheable(reply: FastifyReply, seconds: number): FastifyReply {
    return reply.header("Cache-Control", `public, max-age=${String(seconds)}`);
}

/** Public, self-hosted Scalar reference for the external API. Nothing here reads credentials or user data. */
export const externalDocsRoutes: FastifyPluginAsync = async (application) => {
    application.get("/external/docs", { schema: { hide: true } }, async (_request, reply) =>
        cacheable(reply, 300).header("Content-Security-Policy", documentCsp).type("text/html; charset=utf-8").send(page)
    );
    application.get("/external/docs/scalar.js", { schema: { hide: true } }, async (_request, reply) =>
        cacheable(reply, 3600)
            .type("application/javascript; charset=utf-8")
            .send(await loadScript())
    );
    application.get("/external/openapi.yaml", { schema: { hide: true } }, async (_request, reply) =>
        cacheable(reply, 300)
            .type("application/yaml; charset=utf-8")
            .send(await loadSpecification())
    );
};
