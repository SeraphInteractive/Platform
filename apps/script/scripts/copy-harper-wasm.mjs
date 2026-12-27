import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "public", "wasm");
const wasmCandidates = [
    path.join(root, "node_modules", "harper.js", "dist", "harper_wasm_slim_bg.wasm"),
    path.join(root, "..", "..", "node_modules", "harper.js", "dist", "harper_wasm_slim_bg.wasm")
];
const wasmSrc = wasmCandidates.find((candidate) => fs.existsSync(candidate));
const wasmDest = path.join(outDir, "harper_wasm_slim_bg.wasm");
const workerEntry = path.join(root, "src", "workers", "harperWorker.ts");
const workerDest = path.join(outDir, "harper-worker.js");

if (!wasmSrc) {
    throw new Error("Missing Harper WASM binary in node_modules/harper.js/dist. Run npm install first.");
}

fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(wasmSrc, wasmDest);

const stubNodeFsPlugin = {
    name: "stub-node-fs",
    setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^fs$/ }, (args) => ({ path: args.path, namespace: "stub-fs" }));
        pluginBuild.onLoad({ filter: /.*/, namespace: "stub-fs" }, () => ({
            contents: "export default {}; export function readFile() { throw new Error('fs unavailable in browser worker'); }",
            loader: "js"
        }));
    }
};

await build({
    entryPoints: [workerEntry],
    outfile: workerDest,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2020"],
    minify: true,
    plugins: [stubNodeFsPlugin],
    logLevel: "warning"
});
