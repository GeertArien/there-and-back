import { cpSync } from "node:fs";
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
  // Core finds its recorded geo answers (the fixture providers) at
  // ./fixtures/uk.json next to its code; bundled, that is next to this
  // bundle, so put a copy there. GEO_FIXTURE_PATH still overrides it.
  onSuccess: async () => {
    cpSync("../../packages/core/src/geo/fixtures/uk.json", "dist/fixtures/uk.json");
  },
});
