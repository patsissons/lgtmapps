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
