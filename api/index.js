/**
 * Vercel function entry (committed shim).
 *
 * `scripts/buildVercelEntry.mjs` writes ./_bundle.js during the build; this file
 * exists so Vercel's function detection and the `functions` pattern in
 * vercel.json resolve before the build runs. See that script for why the entry
 * must be bundled (ESM + extensionless TS imports).
 */
export { default } from "./_bundle.js";
