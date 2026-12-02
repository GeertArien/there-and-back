import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    // In dev, the API is the Fastify server. The proxy passes the event
    // stream (/api/events) through as it arrives; no buffering is set up.
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
  build: {
    // Served by apps/server (it looks for ../web/dist next to its own dist).
    outDir: "dist",
  },
  // vitest reads this file too. Tests run in Node; one that needs a DOM says
  // so with `// @vitest-environment happy-dom` at its top.
});
