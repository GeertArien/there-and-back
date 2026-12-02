import { cpSync } from "node:fs";
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  sourcemap: true,
  clean: true,
  target: "node22",
  // Workspace packages export TypeScript source, so bundle them in and keep
  // the image self-contained; node_modules dependencies stay external.
  noExternal: [/^@there-and-back\//],
  skipNodeModulesBundle: true,
  // Core finds its recorded geo answers (the fixture providers) at
  // ./fixtures/uk.json next to its code; bundled, that is next to this
  // bundle, so put a copy there. GEO_FIXTURE_PATH still overrides it.
  onSuccess: async () => {
    cpSync("../../packages/core/src/geo/fixtures/uk.json", "dist/fixtures/uk.json");
  },
});
