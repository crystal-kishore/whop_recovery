import { createPublicKey, verify as cryptoVerify, type JsonWebKey, type KeyObject } from "node:crypto";

/**
 * Verifies the `x-whop-user-token` JWT that Whop attaches to every request
 * made to an app view (dashboard / experience) loaded inside whop.com.
 *
 * The TypeScript `verifyUserToken` helper is not shipped in the current
 * `@whop/sdk`, so this mirrors Whop's own Python SDK implementation
 * (`whop_sdk.lib.verify_user_token`) using only Node's built-in crypto:
 *   - algorithm ES256
 *   - issuer `urn:whopcom:exp-proxy`
 *   - audience must equal our app id (`app_...`)
 *   - keys from https://api.whop.com/.well-known/jwks.json, cached 12h,
 *     refetched (with a 30s cooldown) when a `kid` isn't found.
 */

export const USER_TOKEN_HEADER = "x-whop-user-token";
const JWKS_URL = "https://api.whop.com/.well-known/jwks.json";
const TOKEN_ISSUER = "urn:whopcom:exp-proxy";
const JWKS_CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const JWKS_COOLDOWN_MS = 30 * 1000;
const CLOCK_SKEW_SECONDS = 60;

export class WhopUserTokenError extends Error {}

interface CachedKey {
  kid: string | null;
  key: KeyObject;
}

let cachedKeys: CachedKey[] | null = null;
let fetchedAt = 0;
let lastFetchAttempt = 0;

async function fetchJwks(): Promise<CachedKey[]> {
  lastFetchAttempt = Date.now();
  const response = await fetch(JWKS_URL, {
    headers: { Accept: "application/jwk-set+json, application/json" },
  });
  if (!response.ok) {
    throw new WhopUserTokenError(`Failed to fetch Whop JWKS (HTTP ${response.status}).`);
  }
  const body = (await response.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
  const keys: CachedKey[] = [];
  for (const jwk of body.keys ?? []) {
    try {
      keys.push({ kid: jwk.kid ?? null, key: createPublicKey({ key: jwk, format: "jwk" }) });
    } catch {
      // Skip keys Node can't import (e.g. a future key type).
    }
  }
  if (!keys.length) {
    throw new WhopUserTokenError("Whop JWKS contained no usable keys.");
  }
  cachedKeys = keys;
  fetchedAt = Date.now();
  return keys;
}

async function getKeys(forceRefresh: boolean): Promise<CachedKey[]> {
  const now = Date.now();
  const stale = !cachedKeys || now - fetchedAt > JWKS_CACHE_MAX_AGE_MS;
  const cooldownElapsed = now - lastFetchAttempt > JWKS_COOLDOWN_MS;
  if (stale || (forceRefresh && cooldownElapsed)) {
    return fetchJwks();
  }
  return cachedKeys as CachedKey[];
}

function base64urlDecode(segment: string): Buffer {
  return Buffer.from(segment.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function parseJson(segment: string, what: string): Record<string, unknown> {
  try {
    return JSON.parse(base64urlDecode(segment).toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new WhopUserTokenError(`Invalid user token: malformed ${what}.`);
  }
}

function signatureValid(signingInput: string, signature: Buffer, key: KeyObject): boolean {
  try {
    return cryptoVerify("sha256", Buffer.from(signingInput), { key, dsaEncoding: "ieee-p1363" }, signature);
  } catch {
    return false;
  }
}

/**
 * Returns the Whop user id (`user_...`) of the person viewing the app, or
 * throws WhopUserTokenError if the token is missing, forged, expired, or
 * issued for a different app.
 */
export async function verifyWhopUserToken(token: string | undefined, appId: string): Promise<string> {
  if (!token) {
    throw new WhopUserTokenError(
      "Whop user token not found. Open this page from inside Whop (or enable the dev proxy)."
    );
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new WhopUserTokenError("Invalid user token: not a JWT.");
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = parseJson(headerB64, "header");
  if (header.alg !== "ES256") {
    throw new WhopUserTokenError("Invalid user token: unexpected algorithm.");
  }
  const kid = typeof header.kid === "string" ? header.kid : null;
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = base64urlDecode(signatureB64);

  let verified = false;
  for (const forceRefresh of [false, true]) {
    const keys = await getKeys(forceRefresh);
    const candidates = kid ? keys.filter((k) => k.kid === kid) : keys;
    if (candidates.some((k) => signatureValid(signingInput, signature, k.key))) {
      verified = true;
      break;
    }
  }
  if (!verified) {
    throw new WhopUserTokenError("Invalid user token: signature check failed.");
  }

  const payload = parseJson(payloadB64, "payload");
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (payload.iss !== TOKEN_ISSUER) {
    throw new WhopUserTokenError("Invalid user token: wrong issuer.");
  }
  if (typeof payload.exp === "number" && payload.exp + CLOCK_SKEW_SECONDS < nowSeconds) {
    throw new WhopUserTokenError("Invalid user token: expired.");
  }
  if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_SECONDS > nowSeconds) {
    throw new WhopUserTokenError("Invalid user token: not yet valid.");
  }
  if (typeof payload.aud !== "string" || payload.aud !== appId) {
    throw new WhopUserTokenError("Invalid user token: issued for a different app.");
  }
  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new WhopUserTokenError("Invalid user token: missing user id.");
  }
  return payload.sub;
}
