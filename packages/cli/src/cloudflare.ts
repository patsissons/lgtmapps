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

/** The id of the D1 database with this exact name, or null. */
export async function findD1(
  account: Cloudflare,
  name: string,
): Promise<string | null> {
  const found = await cf<{ uuid: string; name: string }[]>(
    account,
    `/accounts/${account.accountId}/d1/database?name=${encodeURIComponent(name)}&per_page=100`,
  );
  return found.find((database) => database.name === name)?.uuid ?? null;
}

/** The id of the site's D1 database, creating it the first time. */
export async function ensureD1(
  account: Cloudflare,
  name: string,
): Promise<string> {
  const existing = await findD1(account, name);
  if (existing) return existing;
  const created = await cf<{ uuid: string }>(
    account,
    `/accounts/${account.accountId}/d1/database`,
    {
      method: "POST",
      body: JSON.stringify({ name }),
    },
  );
  return created.uuid;
}

export async function deleteD1(
  account: Cloudflare,
  name: string,
): Promise<boolean> {
  const id = await findD1(account, name);
  if (!id) return false;
  await cf(account, `/accounts/${account.accountId}/d1/database/${id}`, {
    method: "DELETE",
  });
  return true;
}

async function r2Exists(account: Cloudflare, bucket: string): Promise<boolean> {
  try {
    await cf(account, `/accounts/${account.accountId}/r2/buckets/${bucket}`);
    return true;
  } catch (err) {
    if (err instanceof CloudflareError && err.status === 404) return false;
    throw err;
  }
}

/** Makes the site's R2 bucket the first time. */
export async function ensureR2(
  account: Cloudflare,
  bucket: string,
): Promise<void> {
  if (await r2Exists(account, bucket)) return;
  await cf(account, `/accounts/${account.accountId}/r2/buckets`, {
    method: "POST",
    body: JSON.stringify({ name: bucket }),
  });
}

/** Deletes a bucket and everything in it (a bucket must be empty to go). */
export async function deleteR2(
  account: Cloudflare,
  bucket: string,
): Promise<boolean> {
  if (!(await r2Exists(account, bucket))) return false;
  const base = `/accounts/${account.accountId}/r2/buckets/${bucket}`;
  for (;;) {
    const objects = await cf<{ key: string }[]>(
      account,
      `${base}/objects?per_page=1000`,
    );
    if (objects.length === 0) break;
    for (const object of objects) {
      await cf(
        account,
        `${base}/objects/${object.key.split("/").map(encodeURIComponent).join("/")}`,
        { method: "DELETE" },
      );
    }
  }
  await cf(account, base, { method: "DELETE" });
  return true;
}
