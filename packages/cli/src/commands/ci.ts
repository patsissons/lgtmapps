import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { siteSecrets } from "../build.ts";
import { loadProject } from "../project.ts";
import { loadSettings, requireSettings } from "../settings.ts";
import { deployWorkflow, previewWorkflow } from "../workflows.ts";

/** Settings a workflow needs that are not secret: stored as repo variables. */
const VARIABLES = [
  "LGTM_DOMAIN",
  "LGTM_AUTH_ISSUER",
  "LGTM_PLATFORM_URL",
  "LGTM_AI_MODELS",
  "LGTM_AI_MONTHLY_LIMIT_USD",
  "LGTM_AI_PREVIEW_LIMIT_USD",
] as const;

/** Runs `gh`, passing the value on stdin so it never appears in a process list. */
function gh(args: string[], cwd: string, input?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, {
      cwd,
      stdio: ["pipe", "ignore", "inherit"],
    });
    child.on("error", () =>
      reject(
        new Error(
          "The GitHub CLI (gh) is needed for this. Install it and run gh auth login.",
        ),
      ),
    );
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`gh ${args.slice(0, 2).join(" ")} failed.`)),
    );
    child.stdin.end(input ?? "");
  });
}

/**
 * `lgtm ci setup`: writes the deploy and preview workflows and gives the
 * repo the secrets and variables they read. Run it once in the site's repo,
 * after `gh repo create`.
 */
export async function ciSetup(
  cwd: string,
  flags: Record<string, string | true>,
): Promise<number> {
  const project = loadProject(cwd);
  const settings = loadSettings(cwd);
  const required = requireSettings(settings, [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
  ]);
  const own = siteSecrets(project, settings);

  const dir = join(cwd, ".github", "workflows");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "lgtm-deploy.yml"),
    deployWorkflow(project.config.secrets),
  );
  writeFileSync(
    join(dir, "lgtm-preview.yml"),
    previewWorkflow(project.config.secrets),
  );
  console.log("Wrote .github/workflows/lgtm-deploy.yml and lgtm-preview.yml");
  if (flags["no-secrets"] === true) return 0;

  const secrets: Record<string, string> = { ...required, ...own };
  if (project.config.ai) {
    Object.assign(
      secrets,
      requireSettings(settings, ["OPENROUTER_MANAGEMENT_KEY"]),
    );
  }
  for (const [name, value] of Object.entries(secrets)) {
    await gh(["secret", "set", name], cwd, value);
  }
  const variables = VARIABLES.filter((name) => settings.all[name]);
  for (const name of variables) {
    await gh(["variable", "set", name], cwd, settings.all[name]);
  }
  console.log(
    `Set ${Object.keys(secrets).length} secrets (${Object.keys(secrets).join(", ")}) and ${variables.length} variables on the GitHub repo.`,
  );
  console.log(
    "Commit the workflows and push: main deploys the site, and each pull request gets a preview.",
  );
  return 0;
}
