import { writeBuild } from "../build.ts";
import { workerExists, type Cloudflare } from "../cloudflare.ts";
import { loadProject } from "../project.ts";
import { wrangler } from "../run.ts";
import { loadSettings, requireSettings } from "../settings.ts";

/** Removes a deployed LGTM site (or one copy of it) from the account. */
export async function destroy(
  cwd: string,
  flags: Record<string, string | true>,
): Promise<number> {
  const project = loadProject(cwd);
  const settings = loadSettings(cwd);
  const required = requireSettings(settings, [
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
    "LGTM_DOMAIN",
  ]);
  const suffix = typeof flags.name === "string" ? flags.name : undefined;
  const { target, configPath } = writeBuild(project, settings, { suffix });
  if (flags.yes !== true) {
    throw new Error(
      `This deletes https://${target.host} and everything stored in it. Run again with --yes to confirm.`,
    );
  }
  const account: Cloudflare = {
    token: required.CLOUDFLARE_API_TOKEN,
    accountId: required.CLOUDFLARE_ACCOUNT_ID,
  };
  if (!(await workerExists(account, target.worker))) {
    console.log(`Nothing to remove: ${target.host} is not deployed.`);
    return 0;
  }
  await wrangler(["delete", "--config", configPath, "--force"], {
    cwd,
    env: {
      CLOUDFLARE_API_TOKEN: account.token,
      CLOUDFLARE_ACCOUNT_ID: account.accountId,
    },
  });
  console.log(`Removed https://${target.host}`);
  return 0;
}
