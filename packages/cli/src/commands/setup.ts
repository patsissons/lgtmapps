import { existsSync, writeFileSync } from "node:fs";
import { cf, type Cloudflare } from "../cloudflare.ts";
import { HOME_ENV, HOME_ENV_TEMPLATE, loadSettings } from "../settings.ts";

interface Check {
  ok: boolean;
  /** A problem that does not stop deploys. */
  optional?: boolean;
  label: string;
  detail?: string;
}

async function attempt(
  label: string,
  work: () => Promise<string | void>,
  optional = false,
): Promise<Check> {
  try {
    const detail = await work();
    return { ok: true, label, detail: detail ?? undefined };
  } catch (err) {
    return { ok: false, optional, label, detail: (err as Error).message };
  }
}

/** Checks that this machine can deploy LGTM sites and says what is missing. */
export async function setup(
  cwd: string,
  fetcher: typeof fetch = fetch,
): Promise<number> {
  if (!existsSync(HOME_ENV)) {
    writeFileSync(HOME_ENV, HOME_ENV_TEMPLATE, { mode: 0o600 });
    console.log(
      `Created ${HOME_ENV}. Fill in the empty values, then run "lgtm setup" again.`,
    );
    return 1;
  }
  const settings = loadSettings(cwd).all;
  const account: Cloudflare = {
    token: settings.CLOUDFLARE_API_TOKEN ?? "",
    accountId: settings.CLOUDFLARE_ACCOUNT_ID ?? "",
    fetcher,
  };
  const checks: Check[] = [];

  const haveCloudflare = Boolean(account.token && account.accountId);
  checks.push({
    ok: haveCloudflare,
    label: "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are set",
  });
  if (haveCloudflare) {
    checks.push(
      await attempt("The token can list Workers on the account", async () => {
        const scripts = await cf<unknown[]>(
          account,
          `/accounts/${account.accountId}/workers/scripts`,
        );
        return `${scripts.length} Workers`;
      }),
      await attempt(
        `The zone ${settings.LGTM_DOMAIN} is on the account`,
        async () => {
          const zones = await cf<{ id: string }[]>(
            account,
            `/zones?name=${encodeURIComponent(settings.LGTM_DOMAIN)}&account.id=${account.accountId}`,
          );
          if (zones.length === 0)
            throw new Error("zone not found, or the token cannot read it");
        },
      ),
    );
  }
  checks.push(
    await attempt(
      `The auth issuer ${settings.LGTM_AUTH_ISSUER} answers`,
      async () => {
        const res = await fetcher(
          `${settings.LGTM_AUTH_ISSUER}/.well-known/openid-configuration`,
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      },
    ),
    {
      ok: Boolean(settings.OPENROUTER_MANAGEMENT_KEY),
      optional: true,
      label: "OPENROUTER_MANAGEMENT_KEY is set",
      detail: settings.OPENROUTER_MANAGEMENT_KEY
        ? undefined
        : "without it, LGTM sites cannot use AI",
    },
  );

  for (const check of checks) {
    const mark = check.ok ? "ok  " : check.optional ? "warn" : "FAIL";
    console.log(
      `${mark}  ${check.label}${check.detail ? `  (${check.detail})` : ""}`,
    );
  }
  const failed = checks.some((check) => !check.ok && !check.optional);
  console.log(
    failed
      ? `\nFix the failures in ${HOME_ENV} and run "lgtm setup" again.`
      : "\nReady to deploy LGTM sites.",
  );
  return failed ? 1 : 0;
}
