// Copies what `pnpm build` made, and the skills, into site/ so that
// apps.lgtm.page serves them. Everything it writes is gitignored.
import { cpSync, mkdirSync, rmSync } from "node:fs";

for (const stale of [
  "site/lgtm.js",
  "site/cli.mjs",
  "site/lib",
  "site/skills",
]) {
  rmSync(stale, { recursive: true, force: true });
}
mkdirSync("site/lib", { recursive: true });
cpSync("dist/lgtm.js", "site/lgtm.js");
cpSync("dist/cli.mjs", "site/cli.mjs");
cpSync("dist/lib", "site/lib", { recursive: true });
cpSync("skills", "site/skills", { recursive: true });
console.log("site/ is ready: lgtm.js, cli.mjs, lib/, skills/");
