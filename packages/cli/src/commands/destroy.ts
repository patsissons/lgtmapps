import { writeBuild } from "../build.ts";
import {
  deleteD1,
  deleteR2,
  workerExists,
  type Cloudflare,
} from "../cloudflare.ts";
import { deleteKey } from "../openrouter.ts";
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
  const removed: string[] = [];
  if (await workerExists(account, target.worker)) {
    await wrangler(["delete", "--config", configPath, "--force"], {
      cwd,
      env: {
        CLOUDFLARE_API_TOKEN: account.token,
        CLOUDFLARE_ACCOUNT_ID: account.accountId,
      },
    });
    removed.push("Worker");
  }
  // Looked up by name, so storage goes even if lgtm.json no longer asks for it.
  if (await deleteD1(account, target.worker)) removed.push("database");
  if (await deleteR2(account, target.worker)) removed.push("files");
  const managementKey = settings.all.OPENROUTER_MANAGEMENT_KEY;
  if (managementKey && (await deleteKey({ managementKey }, target.worker))) {
    removed.push("AI key");
  }
  console.log(
    removed.length > 0
      ? `Removed https://${target.host} (${removed.join(", ")})`
      : `Nothing to remove: ${target.host} is not deployed.`,
  );
  return 0;
}
