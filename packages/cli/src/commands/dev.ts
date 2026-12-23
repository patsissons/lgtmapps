import { existsSync, readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildDir, newSecret, siteSecrets, writeBuild } from "../build.ts";
import { loadProject } from "../project.ts";
import { run } from "../run.ts";
import { WRANGLER_VERSION } from "../generate.ts";
import { loadSettings } from "../settings.ts";

/** Runs the LGTM site locally, with the sign-in stub and local storage. */
export async function dev(
  cwd: string,
  flags: Record<string, string | true>,
): Promise<number> {
  const build = () => {
    const project = loadProject(cwd);
    const settings = loadSettings(cwd);
    const result = writeBuild(project, settings, { dev: true });
    return { project, settings, ...result };
  };
  const { project, settings, configPath } = build();

  // A stable local session secret keeps you signed in across restarts.
  const dir = buildDir(project);
  const secretPath = join(dir, "dev-secret");
  if (!existsSync(secretPath))
    writeFileSync(secretPath, newSecret(), { mode: 0o600 });
  const vars = {
    LGTM_SESSION_SECRET: readFileSync(secretPath, "utf8").trim(),
    ...siteSecrets(project, settings),
  };
  writeFileSync(
    join(dir, ".dev.vars"),
    Object.entries(vars)
      .map(([name, value]) => `${name}=${JSON.stringify(value)}\n`)
      .join(""),
    { mode: 0o600 },
  );

  // New, renamed or removed API files and lgtm.json edits need a new entry.
  const rebuild = () => {
    try {
      build();
    } catch (err) {
      console.error(`lgtm: ${(err as Error).message}`);
    }
  };
  const watchers = [watch(join(cwd, "lgtm.json"), rebuild)];
  if (existsSync(join(cwd, "api")))
    watchers.push(watch(join(cwd, "api"), { recursive: true }, rebuild));

  const port = typeof flags.port === "string" ? flags.port : "8787";
  const state = join(dir, "state");
  if (project.hasMigrations) {
    const applied = await run(
      "npx",
      [
        "--yes",
        `wrangler@${WRANGLER_VERSION}`,
        "d1",
        "migrations",
        "apply",
        "DB",
        "--local",
        "--persist-to",
        state,
        "--config",
        configPath,
      ],
      { cwd, env: { CI: "1" } },
    );
    if (applied.code !== 0) return applied.code;
  }
  try {
    const { code } = await run(
      "npx",
      [
        "--yes",
        `wrangler@${WRANGLER_VERSION}`,
        "dev",
        "--config",
        configPath,
        "--port",
        port,
        "--persist-to",
        join(dir, "state"),
      ],
      { cwd },
    );
    return code;
  } finally {
    for (const watcher of watchers) watcher.close();
  }
}
