import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildDir, newSecret, siteSecrets, writeBuild } from "../build.ts";
import {
  ensureD1,
  ensureR2,
  workerSecretNames,
  type Cloudflare,
} from "../cloudflare.ts";
import { storageNeeds, target as targetOf } from "../generate.ts";
import { ensureSiteKey, parseLimit, resolveModels } from "../openrouter.ts";
import { loadProject } from "../project.ts";
import { wrangler } from "../run.ts";
import { loadSettings, requireSettings } from "../settings.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for the new host to answer as this LGTM site (its certificate can take a minute). */
export async function waitForHealth(
  host: string,
  site: string,
  timeoutMs = 180_000,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetcher(`https://${host}/_lgtm/v1/health`, {
        signal: AbortSignal.timeout(10_000),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        site?: string;
      } | null;
      if (res.ok && body?.ok === true && body.site === site) return true;
    } catch {
      // Not resolvable or no certificate yet.
    }
    if (Date.now() >= deadline) return false;
    await sleep(5000);
  }
}

/** Deploys the LGTM site in `cwd`; with a suffix, an isolated copy of it. */
export async function deploy(
  cwd: string,
  flags: Record<string, string | true>,
): Promise<number> {
  const project = loadProject(cwd);
  const settings = loadSettings(cwd);
  const required = requireSettings(settings, [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
    "LGTM_DOMAIN",
    "LGTM_AUTH_ISSUER",
  ]);
  const suffix = typeof flags.name === "string" ? flags.name : undefined;
  const account: Cloudflare = {
    token: required.CLOUDFLARE_API_TOKEN,
    accountId: required.CLOUDFLARE_ACCOUNT_ID,
  };

  // Storage is made the first time a site needs it and then reused.
  const needs = storageNeeds(project.config, project.hasMigrations);
  const names = targetOf(project.config, required.LGTM_DOMAIN, suffix);
  const d1Id = needs.d1 ? await ensureD1(account, names.worker) : undefined;
  if (needs.r2) await ensureR2(account, names.worker);

  // A site may only call the models the owner's settings allow.
  const ai = project.config.ai;
  const aiModels = ai
    ? resolveModels(ai.models, settings.all.LGTM_AI_MODELS)
    : undefined;
  const { target, configPath } = writeBuild(project, settings, {
    suffix,
    d1Id,
    aiModels,
  });

  // The session secret is made once and then left alone, or every deploy
  // would sign everyone out.
  const secrets = siteSecrets(project, settings);
  const existing = await workerSecretNames(account, target.worker);
  if (!existing.includes("LGTM_SESSION_SECRET"))
    secrets.LGTM_SESSION_SECRET = newSecret();

  // The site's own OpenRouter key, capped; a copy made with --name gets a
  // smaller cap of its own.
  if (ai) {
    const { OPENROUTER_MANAGEMENT_KEY } = requireSettings(settings, [
      "OPENROUTER_MANAGEMENT_KEY",
    ]);
    const limit = suffix
      ? parseLimit(
          settings.all.LGTM_AI_PREVIEW_LIMIT_USD,
          "LGTM_AI_PREVIEW_LIMIT_USD",
        )
      : parseLimit(
          settings.all.LGTM_AI_MONTHLY_LIMIT_USD,
          "LGTM_AI_MONTHLY_LIMIT_USD",
        );
    const key = await ensureSiteKey(
      { managementKey: OPENROUTER_MANAGEMENT_KEY },
      target.worker,
      limit,
      existing.includes("LGTM_OPENROUTER_KEY"),
    );
    if (key) secrets.LGTM_OPENROUTER_KEY = key;
  }

  const secretsPath = join(buildDir(project), "secrets.json");
  const env = {
    CLOUDFLARE_API_TOKEN: account.token,
    CLOUDFLARE_ACCOUNT_ID: account.accountId,
  };
  console.log(`Deploying ${project.config.name} to https://${target.host} ...`);
  if (project.hasMigrations) {
    await wrangler(
      ["d1", "migrations", "apply", "DB", "--remote", "--config", configPath],
      { cwd, env: { ...env, CI: "1" } },
    );
  }
  try {
    writeFileSync(secretsPath, JSON.stringify(secrets), { mode: 0o600 });
    await wrangler(
      ["deploy", "--config", configPath, "--secrets-file", secretsPath],
      { cwd, env },
    );
  } finally {
    rmSync(secretsPath, { force: true });
  }

  // In GitHub Actions, later steps can read the address as an output.
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `url=https://${target.host}\n`);
  }
  if (flags["no-wait"] === true) return 0;
  process.stdout.write("Waiting for the site to answer ... ");
  if (await waitForHealth(target.host, project.config.name)) {
    console.log(`live\n\n  https://${target.host}`);
    return 0;
  }
  // A machine that looked the host up before it existed can keep "no such
  // host" cached for a while, though the rest of the world resolves it.
  if (await resolvesPublicly(target.host)) {
    console.log(
      `deployed\n\n  https://${target.host}\n\nThe site is live and resolves on public DNS, but this machine could not reach it yet: its DNS cache is probably stale. It will clear on its own.`,
    );
    return 0;
  }
  console.log(
    `not yet\n\nThe deploy succeeded but https://${target.host} is not answering yet. A new host's certificate can take a few minutes.`,
  );
  return 1;
}

/** Asks a public resolver, over HTTPS, whether the host has an address. */
export async function resolvesPublicly(
  host: string,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const res = await fetcher(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
      {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(10_000),
      },
    );
    const body = (await res.json()) as { Status?: number; Answer?: unknown[] };
    return res.ok && body.Status === 0 && (body.Answer?.length ?? 0) > 0;
  } catch {
    return false;
  }
}
