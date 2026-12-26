import { updateCreatorTokens, type CreatorAccountRecord } from "../db/schema";

/**
 * Keeps creators' Whop OAuth access tokens usable over time.
 *
 * Whop issues short-lived access tokens with a refresh token (OAuth 2.1 +
 * PKCE, docs.whop.com/developer/guides/oauth). Without renewal, every
 * Whop API call made on a creator's behalf (membership lookup for the
 * update-card link, the member's linked Discord id) starts failing once
 * the token expires, so recovery messages go out with no link or not at
 * all. This module renews the token shortly before it expires, and once
 * more if Whop rejects it with 401.
 */

const WHOP_TOKEN_URL = "https://api.whop.com/oauth/token";
// Renew this long before the stored expiry, to leave room for clock skew
// and slow requests.
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

function isExpiringSoon(expiresAt: string | null, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const expiry = new Date(expiresAt).getTime();
  return Number.isFinite(expiry) && expiry - now <= REFRESH_MARGIN_MS;
}

/**
 * Exchanges the creator's refresh token for a new access token and stores
 * it. Returns the new access token, or null (logging why) if the creator
 * has no refresh token or Whop refuses, in which case they must reconnect.
 */
export async function refreshCreatorToken(creator: CreatorAccountRecord): Promise<string | null> {
  const clientId = process.env.WHOP_CLIENT_ID;
  if (!creator.refresh_token || !clientId) {
    console.error(
      `[whopTokens] Cannot renew token for creator ${creator.id}: ${!clientId ? "WHOP_CLIENT_ID not set" : "no refresh token"}.`
    );
    return null;
  }

  try {
    const response = await fetch(WHOP_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: creator.refresh_token,
        client_id: clientId,
      }),
    });

    if (!response.ok) {
      console.error(`[whopTokens] Token renewal for creator ${creator.id} failed (${response.status}).`);
      return null;
    }

    const token = (await response.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!token.access_token) {
      console.error(`[whopTokens] Token renewal for creator ${creator.id} returned no access token.`);
      return null;
    }

    const expiresAt = token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null;
    updateCreatorTokens(creator.id, {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? null,
      expiresAt,
    });
    // Keep the in-memory record in step for the rest of this request.
    creator.access_token = token.access_token;
    if (token.refresh_token) creator.refresh_token = token.refresh_token;
    creator.expires_at = expiresAt;
    return token.access_token;
  } catch (err) {
    console.error(`[whopTokens] Token renewal for creator ${creator.id} errored:`, (err as Error).message);
    return null;
  }
}

/** Returns an access token for the creator, renewing it first if it is about to expire. */
export async function getValidAccessToken(creator: CreatorAccountRecord): Promise<string | null> {
  if (isExpiringSoon(creator.expires_at)) {
    return (await refreshCreatorToken(creator)) ?? creator.access_token ?? null;
  }
  return creator.access_token ?? null;
}

/**
 * GETs a Whop API URL on the creator's behalf. Renews the token first if
 * it is about to expire, and once more if Whop answers 401.
 */
export async function fetchAsCreator(creator: CreatorAccountRecord, url: string): Promise<Response> {
  const token = await getValidAccessToken(creator);
  const first = await fetch(url, { headers: { Authorization: `Bearer ${token ?? ""}` } });
  if (first.status !== 401) return first;

  const renewed = await refreshCreatorToken(creator);
  if (!renewed) return first;
  return fetch(url, { headers: { Authorization: `Bearer ${renewed}` } });
}
