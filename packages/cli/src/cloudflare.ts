/** The few Cloudflare API calls the CLI makes itself. */
export interface Cloudflare {
  token: string;
  accountId: string;
  fetcher?: typeof fetch;
}

interface Envelope<T> {
  success: boolean;
  result: T;
  errors?: { code: number; message: string }[];
}

export class CloudflareError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "CloudflareError";
    this.status = status;
  }
}

export async function cf<T>(
  account: Cloudflare,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await (account.fetcher ?? fetch)(
    `https://api.cloudflare.com/client/v4${path}`,
    {
      ...init,
      headers: {
        authorization: `Bearer ${account.token}`,
        "content-type": "application/json",
        ...init.headers,
      },
    },
  );
  const body = (await res.json().catch(() => null)) as Envelope<T> | null;
  if (!res.ok || !body?.success) {
    const detail =
      body?.errors?.map((error) => error.message).join("; ") ||
      `HTTP ${res.status}`;
    throw new CloudflareError(res.status, `Cloudflare: ${detail}`);
  }
  return body.result;
}

/** Names of the secrets a Worker already has; empty if it does not exist. */
export async function workerSecretNames(
  account: Cloudflare,
  worker: string,
): Promise<string[]> {
  try {
    const secrets = await cf<{ name: string }[]>(
      account,
      `/accounts/${account.accountId}/workers/scripts/${worker}/secrets`,
    );
    return secrets.map((secret) => secret.name);
  } catch (err) {
    if (err instanceof CloudflareError && err.status === 404) return [];
    throw err;
  }
}

export async function workerExists(
  account: Cloudflare,
  worker: string,
): Promise<boolean> {
  const scripts = await cf<{ id: string }[]>(
    account,
    `/accounts/${account.accountId}/workers/scripts`,
  );
  return scripts.some((script) => script.id === worker);
}
