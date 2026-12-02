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
});
