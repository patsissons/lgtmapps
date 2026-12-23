import { toBase64Url, utf8ToBase64Url } from "./base64.ts";

export const ISSUER = "https://auth.test";

/** A stand-in OpenID Connect issuer that signs real ES256 tokens. */
export async function makeIssuer() {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = {
    ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as object),
    kid: "k1",
  };

  async function sign(
    claims: Record<string, unknown>,
    key = pair.privateKey,
    kid = "k1",
  ): Promise<string> {
    const head = utf8ToBase64Url(
      JSON.stringify({ alg: "ES256", typ: "JWT", kid }),
    );
    const body = utf8ToBase64Url(JSON.stringify(claims));
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      new TextEncoder().encode(`${head}.${body}`),
    );
    return `${head}.${body}.${toBase64Url(new Uint8Array(signature))}`;
  }

  const state = {
    /** What /token answers with next; set by each test. */
    idToken: "",
    tokenStatus: 200,
    tokenRequests: [] as URLSearchParams[],
  };

  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (url.origin !== ISSUER) return new Response("nope", { status: 404 });
    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        return Response.json({
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
          end_session_endpoint: `${ISSUER}/logout`,
        });
      case "/jwks":
        return Response.json({ keys: [jwk] });
      case "/token":
        state.tokenRequests.push(new URLSearchParams(String(init?.body)));
        return Response.json(
          state.tokenStatus === 200
            ? { id_token: state.idToken }
            : { error: "invalid_grant" },
          {
            status: state.tokenStatus,
          },
        );
      default:
        return new Response("nope", { status: 404 });
    }
  }) as typeof fetch;

  return { sign, state, fetcher, jwk };
}

/** Cookies a response sets, as a jar; an emptied cookie is removed. */
export function applyCookies(
  jar: Record<string, string>,
  response: Response,
): void {
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(";");
    const index = pair.indexOf("=");
    const name = pair.slice(0, index);
    const value = pair.slice(index + 1);
    if (value === "") delete jar[name];
    else jar[name] = value;
  }
}

export function cookieHeaderFrom(jar: Record<string, string>): string {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}
