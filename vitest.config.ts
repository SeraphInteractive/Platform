import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        projects: ["packages/*", "apps/*", { test: { name: "scripts", include: ["scripts/test/**/*.test.ts"] } }],
        exclude: ["**/node_modules/**", "**/.next/**", "**/dist/**"]
    }
});
