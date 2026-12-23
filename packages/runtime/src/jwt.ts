import { base64UrlToUtf8, fromBase64Url } from "./base64.ts";

export interface IdClaims {
  iss: string;
  sub: string;
  aud: string;
  exp: number;
  [claim: string]: unknown;
}

interface Jwk {
  kty: string;
  crv?: string;
  x?: string;
  y?: string;
  kid?: string;
}

const encoder = new TextEncoder();

function parsePart(part: string): Record<string, unknown> | null {
  const text = base64UrlToUtf8(part);
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Verifies an ES256 id_token against the issuer's published keys and checks
 * issuer, audience and expiry. Null for anything that does not hold up.
 */
export async function verifyIdToken(
  token: string,
  keys: readonly Jwk[],
  expected: { issuer: string; audience: string; now: number },
): Promise<IdClaims | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const header = parsePart(parts[0]);
  const claims = parsePart(parts[1]);
  const signature = fromBase64Url(parts[2]);
  if (!header || !claims || !signature || header.alg !== "ES256") return null;
  const jwk = keys.find(
    (key) => key.kid === header.kid && key.kty === "EC" && key.crv === "P-256",
  );
  if (!jwk) return null;
  let valid: boolean;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature,
      encoder.encode(`${parts[0]}.${parts[1]}`),
    );
  } catch {
    return null;
  }
  if (
    !valid ||
    claims.iss !== expected.issuer ||
    claims.aud !== expected.audience ||
    typeof claims.sub !== "string" ||
    claims.sub === "" ||
    typeof claims.exp !== "number" ||
    claims.exp <= expected.now
  ) {
    return null;
  }
  return claims as IdClaims;
}

export type { Jwk };
