/**
 * Checks what access a Whop user has to a resource, via
 * GET /api/v1/users/{user_id}/access/{resource_id}
 * (docs.whop.com/developer/guides/authentication). Called with our app API
 * key from the server only.
 *
 * For a dashboard view the resource is the company (`biz_...`) and only
 * `access_level === "admin"` may see it.
 */

const WHOP_API_BASE = "https://api.whop.com/api/v1";
const API_VERSION_DATE = "2026-06-09";

export type WhopAccessLevel = "admin" | "customer" | "no_access";

export interface WhopAccessResult {
  hasAccess: boolean;
  accessLevel: WhopAccessLevel;
}

export class WhopAccessError extends Error {}

export async function checkWhopAccess(userId: string, resourceId: string): Promise<WhopAccessResult> {
  const apiKey = process.env.WHOP_API_KEY;
  if (!apiKey) {
    throw new WhopAccessError("WHOP_API_KEY is not configured.");
  }

  const url = `${WHOP_API_BASE}/users/${encodeURIComponent(userId)}/access/${encodeURIComponent(resourceId)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Api-Version-Date": API_VERSION_DATE,
      },
    });
  } catch (err) {
    throw new WhopAccessError(`Failed to reach Whop access endpoint: ${(err as Error).message}`);
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new WhopAccessError(`Whop access check failed (${response.status}): ${body}`);
  }

  const body = (await response.json()) as { has_access?: boolean; access_level?: string };
  const level = body.access_level === "admin" || body.access_level === "customer" ? body.access_level : "no_access";
  return { hasAccess: body.has_access === true, accessLevel: level };
}
