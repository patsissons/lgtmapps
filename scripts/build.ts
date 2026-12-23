// Bundles each package into the single file that apps.lgtm.page serves.
import { build } from "esbuild";

const common = {
  bundle: true,
  format: "esm",
  target: "es2022",
  logLevel: "info",
} as const;

await build({
  ...common,
  entryPoints: ["packages/client/src/index.ts"],
  outfile: "dist/lgtm.js",
  platform: "browser",
  minify: true,
});
await build({
  ...common,
  entryPoints: ["packages/runtime/src/index.ts"],
  outfile: "dist/runtime.mjs",
  platform: "neutral",
});
await build({
  ...common,
  entryPoints: ["packages/cli/src/index.ts"],
  outfile: "dist/cli.mjs",
  platform: "node",
});
