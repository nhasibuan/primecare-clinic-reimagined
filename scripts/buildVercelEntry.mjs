/**
 * Bundles the serverless entry into `api/index.js`.
 *
 * Why a build step instead of a plain `api/index.ts`: the repo is ESM
 * (`"type": "module"`) and the server code uses extensionless TS imports, which
 * Vercel's Node builder emits verbatim — Node then cannot resolve
 * `../server/_core/app`. Bundling here inlines our own modules so the function
 * has only bare (node_modules) imports left, exactly like the VM build.
 */
import { build } from "esbuild";

await build({
  entryPoints: ["server/vercelEntry.ts"],
  outfile: "api/_bundle.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  logLevel: "info",
});
