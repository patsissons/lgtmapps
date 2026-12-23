// Bundles each package into the single file that apps.lgtm.page serves.
import { readFileSync } from "node:fs";
import { build, type Plugin } from "esbuild";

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

// Shared modules, one self-contained file each, for any LGTM site to import.
for (const name of ["markdown", "editor"]) {
  await build({
    ...common,
    entryPoints: [`packages/modules/src/${name}.js`],
    outfile: `dist/lib/${name}.js`,
    platform: "browser",
    minify: true,
  });
}

// The CLI carries the runtime it deploys, so a CLI version is a runtime
// version and a deploy needs nothing but the one file.
const runtimeText: Plugin = {
  name: "lgtm-runtime-text",
  setup(build) {
    build.onResolve({ filter: /^lgtm:runtime$/ }, () => ({
      path: "runtime",
      namespace: "lgtm-runtime",
    }));
    build.onLoad({ filter: /.*/, namespace: "lgtm-runtime" }, () => ({
      contents: readFileSync("dist/runtime.mjs", "utf8"),
      loader: "text",
    }));
  },
};

await build({
  ...common,
  entryPoints: ["packages/cli/src/index.ts"],
  outfile: "dist/cli.mjs",
  platform: "node",
  plugins: [runtimeText],
});
