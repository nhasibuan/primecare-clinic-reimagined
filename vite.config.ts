import { jsxLocPlugin } from "@builder.io/vite-plugin-jsx-loc";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";
import { vitePluginManusRuntime } from "vite-plugin-manus-runtime";

/**
 * Vite configuration.
 *
 * The scaffold's debug collector (a dev-only middleware that accepted browser
 * logs and wrote them under `.manus-logs/`, plus a script injected into every
 * dev page) is gone: it existed to let the generating agent watch a remote
 * browser, nothing in the product used it, and it was an unauthenticated POST
 * endpoint in the dev server. `vitePluginManusRuntime` stays for now — the
 * client's auth hook still expects the runtime globals it defines, so removing
 * it is a login-flow change, not a cleanup (see DUE_DILIGENCE §9).
 */
const plugins = [react(), tailwindcss(), jsxLocPlugin(), vitePluginManusRuntime()];

export default defineConfig({
  plugins,
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  envDir: path.resolve(import.meta.dirname),
  root: path.resolve(import.meta.dirname, "client"),
  publicDir: path.resolve(import.meta.dirname, "client", "public"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Vite 8: object form of manualChunks was removed — use the function form.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "vendor";
          if (id.includes("@radix-ui")) return "ui";
          if (id.includes("recharts")) return "charts";
          return undefined;
        },
      },
    },
  },
  server: {
    host: true,
    // Dev-only host allowlist. The scaffold's five Manus preview domains are
    // gone; a tunnel to this host is served under the clinic's own zone.
    allowedHosts: [".berkatinsani.id", "localhost", "127.0.0.1"],
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
