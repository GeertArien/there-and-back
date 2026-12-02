import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  sourcemap: true,
  clean: true,
  // Workspace packages export TypeScript source, so bundle them in; that is
  // what lets `node packages/mcp/dist/index.js` run inside the image.
  noExternal: [/^@there-and-back\//],
  skipNodeModulesBundle: true,
});
