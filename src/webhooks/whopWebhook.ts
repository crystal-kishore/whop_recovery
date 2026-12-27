import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import {
  getCreatorAccountByCompanyId,
  getFailedPaymentByWhopId,
  insertFailedPayment,
  recoverFailedPaymentsForCustomer,
} from "../db/schema";
import { sendRecoveryMessage } from "../messaging/sendRecovery";
import { fetchAsCreator } from "../auth/whopTokens";
import type { CreatorAccountRecord } from "../db/schema";

/**
 * Signing secrets accepted on POST /webhooks/whop. Two kinds of webhook
 * deliver here, each with its own secret:
 *   - WHOP_WEBHOOK_SECRET: a business-level webhook (Developer > Webhooks
 *     on one business), which only covers that one business.
 *   - WHOP_APP_WEBHOOK_SECRET: the app-level webhook (the app's own
 *     Webhooks tab), which covers every business that installed the app
 *     from the App Store. Without it, installed creators' payment events
 *     never reach us.
 * Either may hold several comma-separated secrets, for rotation.
 */
function webhookSigningSecrets(): string[] {
  return [process.env.WHOP_WEBHOOK_SECRET, process.env.WHOP_APP_WEBHOOK_SECRET]
    .flatMap((value) => (value ?? "").split(","))
    .map((value) => value.trim())
    .filter(Boolean);
}

// Reject requests whose webhook-timestamp is further than this from now, to
// prevent replay attacks (matches Whop's documented 5 minute tolerance).
const MAX_TIMESTAMP_DRIFT_SECONDS = 5 * 60;

export class WhopWebhookError extends Error {}
export class WebhookVerificationError extends Error {}

/**
 * Verifies and parses an incoming Whop webhook request.
 *
 * Whop webhooks follow the Standard Webhooks header format (`webhook-id`,
 * `webhook-timestamp`, `webhook-signature: v1,<base64>`), but the signing
 * secret Whop issues (a `ws_<hex>` string, from the dashboard or
 * `POST /api/v1/webhooks`) is NOT the base64 `whsec_` format the generic
 * `standardwebhooks`/svix libraries expect — passing it to those libraries
 * fails verification. Whop's own SDK helper (`@whop/sdk/helpers`,
 * `unwrapWebhook`) isn't available in the currently installed SDK version,
 * so this implements Whop's documented "Verify without an SDK" scheme
 * directly: HMAC-SHA256 over `${webhook-id}.${webhook-timestamp}.${rawBody}`
 * using the `ws_...` secret string as-is as the HMAC key, base64-encoded,
 * compared against the `webhook-signature` header in constant time.
 * (See https://docs.whop.com/webhooks)
 *
 * Throws `WebhookVerificationError` if the signature or timestamp is
 * invalid, or `WhopWebhookError` if the secret isn't configured.
 */
export function verifyAndParseWhopWebhook(rawBody: Buffer, headers: Record<string, string>): unknown {
  const secrets = webhookSigningSecrets();
  if (secrets.length === 0) {
    throw new WhopWebhookError("Neither WHOP_WEBHOOK_SECRET nor WHOP_APP_WEBHOOK_SECRET is configured.");
  }

  const webhookId = headers["webhook-id"];
  const webhookTimestamp = headers["webhook-timestamp"];
  const webhookSignatureHeader = headers["webhook-signature"];

  if (!webhookId || !webhookTimestamp || !webhookSignatureHeader) {
    throw new WebhookVerificationError("Missing required webhook signature headers.");
  }

  const timestampSeconds = Number(webhookTimestamp);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestampSeconds) || Math.abs(nowSeconds - timestampSeconds) > MAX_TIMESTAMP_DRIFT_SECONDS) {
    throw new WebhookVerificationError("Webhook timestamp is too old or too far in the future.");
  }

  const signedContent = `${webhookId}.${webhookTimestamp}.${rawBody.toString("utf8")}`;
  const expectedSignatures = secrets.map((secret) =>
    createHmac("sha256", secret).update(signedContent, "utf8").digest()
  );

  // The header may contain multiple space-separated "v1,<base64>" values;
  // accept if any of them match.
  const providedSignatures = webhookSignatureHeader
    .split(" ")
    .map((entry) => entry.split(",")[1])
    .filter((sig): sig is string => Boolean(sig));

  const isValid = providedSignatures.some((sig) => {
    let sigBuffer: Buffer;
    try {
      sigBuffer = Buffer.from(sig, "base64");
    } catch {
      return false;
    }
    return expectedSignatures.some(
      (expected) => sigBuffer.length === expected.length && timingSafeEqual(sigBuffer, expected)
    );
  });

  if (!isValid) {
    throw new WebhookVerificationError("Invalid webhook signature.");
  }

  return JSON.parse(rawBody.toString("utf8"));
}


/**
 * Shape of Whop's real `payment.failed` event `data` (the full Payment
 * resource), confirmed against a live webhook delivery. This differs
 * substantially from the Standard Webhooks "guessed" shape originally coded
 * against: there's no flat `amount_due`/`customer`/`recovery_link`/
 * `whop_account_id` — instead amounts are on `total`/`subtotal`, the
 * customer is `user` (name/email) plus a separate `customer_phone` (or
 * `member.phone`/`membership.phone_number`), the failure text is
 * `failure_message`, and the account is `company.id`.
 *
 * `membership.id`: used to look up the real recovery link. Whop's Legacy
 * Membership resource (`GET /api/v1/memberships/{id}`, still fully
 * supported alongside the newer versioned API — see
 * docs.whop.com/api-reference/memberships/membership) carries a
 * `manage_url` field: "The URL where the customer can view and manage this
 * membership, including cancellation and plan changes." That's the real,
 * customer-specific billing portal link we want, fetched fresh per webhook
 * rather than constructed by hand from product/plan/membership ids (Whop
 * documents no such construction scheme).
 */
/**
 * Whop's newer, date-pinned webhook payloads (the app-wide webhook is pinned
 * to 2026-12-23) differ from the older shape above: `total`/`subtotal` are
 * Money objects ({ amount: "49.00", currency: "usd", ... }), the business is
 * `account_id` (on the payment and at the top of the envelope) instead of
 * `company.id`, the membership is `membership_id`, and the email can be
 * `customer_email`. The helpers below accept both shapes.
 */
interface WhopMoney {
  amount?: string | number | null;
  currency?: string | null;
}

interface WhopEnvelope {
  account_id?: string | null;
  company_id?: string | null;
}

interface WhopPaymentFailedEvent extends WhopEnvelope {
  type: "payment.failed";
  data: {
    id: string;
    total?: number | WhopMoney | null;
    subtotal?: number | WhopMoney | null;
    account_id?: string | null;
    membership_id?: string | null;
    customer_email?: string | null;
    recovery_url?: string | null;
    currency?: string;
    failure_message?: string;
    company?: { id?: string; title?: string };
    customer_phone?: string | null;
    member?: { phone?: string | null };
    membership?: { id?: string; phone_number?: string | null };
    user?: { id?: string; name?: string; email?: string };
  };
}

function isPaymentFailedEvent(payload: unknown): payload is WhopPaymentFailedEvent {
  if (typeof payload !== "object" || payload === null) return false;
  const candidate = payload as Record<string, unknown>;
  return (
    candidate.type === "payment.failed" &&
    typeof candidate.data === "object" &&
    candidate.data !== null &&
    typeof (candidate.data as Record<string, unknown>).id === "string"
  );
}

interface WhopPaymentSucceededEvent extends WhopEnvelope {
  type: "payment.succeeded";
  data: {
    id: string;
    account_id?: string | null;
    customer_email?: string | null;
    company?: { id?: string; title?: string };
    customer_phone?: string | null;
    member?: { phone?: string | null };
    membership?: { phone_number?: string | null };
    user?: { id?: string; name?: string; email?: string };
  };
}

/**
 * Matches a payment.succeeded event's shape. Note: Whop's success event
 * isn't guaranteed to reference the id of a prior failed charge, so
 * `recoverFailedPaymentsForCustomer` correlates by customer email/phone
 * within the same creator account instead of by payment id.
 */
function isPaymentSucceededEvent(payload: unknown): payload is WhopPaymentSucceededEvent {
  if (typeof payload !== "object" || payload === null) return false;
  const candidate = payload as Record<string, unknown>;
  return (
    candidate.type === "payment.succeeded" &&
    typeof candidate.data === "object" &&
    candidate.data !== null &&
    typeof (candidate.data as Record<string, unknown>).id === "string"
  );
}

/** Picks the first available customer phone from the several places Whop may put it. */
function extractCustomerPhone(data: {
  customer_phone?: string | null;
  member?: { phone?: string | null };
  membership?: { phone_number?: string | null };
}): string | null {
  return data.customer_phone ?? data.member?.phone ?? data.membership?.phone_number ?? null;
}

/** The business id, from whichever place this payload version puts it. */
function extractCompanyId(
  envelope: WhopEnvelope,
  data: { company?: { id?: string }; account_id?: string | null }
): string | null {
  const id = data.company?.id ?? data.account_id ?? envelope.account_id ?? envelope.company_id ?? null;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** A plain number from either a number or a Money object; 0 if neither. */
function moneyToNumber(value: number | WhopMoney | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object") {
    const n = typeof value.amount === "number" ? value.amount : parseFloat(String(value.amount ?? ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function moneyCurrency(value: number | WhopMoney | null | undefined): string | null {
  return value && typeof value === "object" && typeof value.currency === "string" ? value.currency : null;
}

/** Only strings reach the database; anything else becomes null. */
function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

const WHOP_API_BASE = "https://api.whop.com/api/v1";

/**
 * Fetches the real, customer-specific billing portal link (`manage_url`)
 * and the product/plan title (e.g. "GitHub Coding Community") for a
 * membership from Whop's Membership resource -- the product title lets
 * recovery messages tell the customer exactly which product/community the
 * payment is for, not just which creator. Never throws — logs the reason
 * and returns nulls if the membership id is missing, no creator access
 * token is available, or the request fails, so a lookup problem can never
 * crash webhook processing.
 */
async function fetchMembershipManageUrl(
  membershipId: string | null | undefined,
  creator: CreatorAccountRecord | null
): Promise<{ manageUrl: string | null; productName: string | null }> {
  if (!membershipId) {
    console.error("[whopWebhook] Cannot fetch manage_url: payment event had no membership id.");
    return { manageUrl: null, productName: null };
  }
  if (!creator) {
    console.error(`[whopWebhook] Cannot fetch manage_url for membership ${membershipId}: business not connected.`);
    return { manageUrl: null, productName: null };
  }

  try {
    const response = await fetchAsCreator(creator, `${WHOP_API_BASE}/memberships/${membershipId}`);

    if (!response.ok) {
      const body = await response.text();
      console.error(
        `[whopWebhook] Failed to fetch membership ${membershipId}: ${response.status} ${body}`
      );
      return { manageUrl: null, productName: null };
    }

    const membership = (await response.json()) as {
      manage_url?: string | null;
      product?: { title?: string | null } | null;
    };
    return {
      manageUrl: membership.manage_url ?? null,
      productName: membership.product?.title ?? null,
    };
  } catch (err) {
    console.error(`[whopWebhook] Error fetching membership ${membershipId}:`, (err as Error).message);
    return { manageUrl: null, productName: null };
  }
}

/**
 * Resolves a customer's linked Discord account id via Whop's Users API
 * (`GET /api/v1/users/{id}`, see docs.whop.com/api-reference/beta/users/user).
 * The response's `social_accounts` array lists every social account linked
 * to that user; Discord/X entries are included even when looking up
 * someone else's profile (Whop treats them as public), unlike email which
 * is self-view only. Each entry's `external_id` is the platform-specific
 * id -- for a `platform: "discord"` entry, that's the real Discord user
 * snowflake needed to open a DM, as opposed to `id`, which is a Whop-
 * internal social-account id (e.g. "discord_123...").
 *
 * Never throws -- logs the reason and returns `null` if the user id is
 * missing, no creator access token is available, the customer has no
 * linked Discord account, or the request fails, so a lookup problem can
 * never crash webhook processing (the customer just falls back to
 * WhatsApp/email).
 */
async function fetchDiscordId(
  userId: string | null | undefined,
  creator: CreatorAccountRecord | null
): Promise<string | null> {
  if (!userId) {
    console.error("[whopWebhook] Cannot fetch discord_id: payment event had no user id.");
    return null;
  }
  if (!creator) {
    console.error(`[whopWebhook] Cannot fetch discord_id for user ${userId}: business not connected.`);
    return null;
  }

  try {
    const response = await fetchAsCreator(creator, `${WHOP_API_BASE}/users/${userId}`);

    if (!response.ok) {
      const body = await response.text();
      console.error(`[whopWebhook] Failed to fetch user ${userId}: ${response.status} ${body}`);
      return null;
    }

    const user = (await response.json()) as {
      social_accounts?: { platform?: string; external_id?: string | null }[];
    };
    const discordAccount = user.social_accounts?.find((account) => account.platform === "discord");
    return discordAccount?.external_id ?? null;
  } catch (err) {
    console.error(`[whopWebhook] Error fetching user ${userId}:`, (err as Error).message);
    return null;
  }
}

/** POST /webhooks/whop — verifies and processes Whop payment.failed events. */
export async function handleWhopWebhook(req: Request, res: Response): Promise<void> {
  const rawBody = req.rawBody;
  if (!rawBody) {
    console.error("[whopWebhook] Raw request body was not captured; check body parser setup.");
    res.status(500).json({ error: "Raw request body was not captured." });
    return;
  }

  let payload: unknown;
  try {
    payload = verifyAndParseWhopWebhook(rawBody, req.headers as Record<string, string>);
  } catch (err) {
    if (err instanceof WebhookVerificationError) {
      res.status(401).json({ error: "Invalid webhook signature." });
      return;
    }
    console.error("[whopWebhook] Signature verification error:", (err as Error).message);
    res.status(500).json({ error: "Webhook signature verification is not configured correctly." });
    return;
  }

  if (!isPaymentFailedEvent(payload)) {
    if (isPaymentSucceededEvent(payload)) {
      const { data } = payload;
      try {
        const companyId = extractCompanyId(payload, data);
        const creatorAccount = companyId ? getCreatorAccountByCompanyId(companyId) : null;

        const recovered = recoverFailedPaymentsForCustomer({
          creatorAccountId: creatorAccount?.id ?? null,
          customerEmail: str(data.user?.email) ?? str(data.customer_email),
          customerPhone: extractCustomerPhone(data),
        });

        res.status(200).json({ received: true, recoveredCount: recovered.length });
      } catch (err) {
        console.error("[whopWebhook] Failed to process payment.succeeded event:", (err as Error).message);
        res.status(500).json({ error: "Failed to process payment.succeeded event." });
      }
      return;
    }

    // Not an event this endpoint handles — acknowledge so Whop doesn't keep
    // retrying, but don't process it further.
    res.status(200).json({ received: true, ignored: true });
    return;
  }

  const { data } = payload;

  try {
    const companyId = extractCompanyId(payload, data);
    const creatorAccount = companyId ? getCreatorAccountByCompanyId(companyId) : null;

    const { manageUrl: recoveryLink, productName } = await fetchMembershipManageUrl(
      data.membership?.id ?? str(data.membership_id) ?? undefined,
      creatorAccount
    );
    const discordId = await fetchDiscordId(data.user?.id, creatorAccount);
    // Prefer the name captured from Whop's Accounts API at OAuth time (the
    // creator's actual business/community display name); fall back to
    // whatever the webhook payload itself provides, so recovery messages
    // still identify the community even for creators who connected before
    // this lookup existed or whose lookup failed.
    const companyName = creatorAccount?.whop_company_name ?? data.company?.title ?? null;

    // Whop can deliver the same event more than once (retries, or a
    // business that has both its own webhook and the app webhook). Check
    // right before the insert, after every await above, so two copies can't
    // both pass: a repeat updates the record but never sends a second DM.
    const alreadySeen = data.id ? getFailedPaymentByWhopId(data.id) !== null : false;

    const stored = insertFailedPayment({
      whopPaymentId: data.id,
      creatorAccountId: creatorAccount?.id ?? null,
      customerName: str(data.user?.name),
      customerEmail: str(data.user?.email) ?? str(data.customer_email),
      customerPhone: str(extractCustomerPhone(data)),
      discordId,
      companyName: str(companyName),
      productName,
      amountDue: moneyToNumber(data.total) ?? moneyToNumber(data.subtotal) ?? 0,
      currency: str(data.currency) ?? moneyCurrency(data.total) ?? "usd",
      failureReason: str(data.failure_message),
      recoveryLink,
      rawEvent: rawBody.toString("utf8"),
    });

    res.status(200).json({ received: true, id: stored.id });

    // With the app-level webhook, every business that installed the app
    // sends events, including ones that never finished setup. Without a
    // connected account we have no link, no Discord lookup and no one to
    // bill, so the payment is recorded but nothing is sent.
    if (alreadySeen) {
      console.log(`[whopWebhook] Payment ${stored.id} was already received; not sending again.`);
      return;
    }

    if (!creatorAccount) {
      console.warn(
        `[whopWebhook] Payment ${stored.id} is for a business that hasn't connected yet; recorded, not sent.`
      );
      return;
    }

    // Fire the initial WhatsApp recovery message without blocking the
    // webhook acknowledgment. Errors are logged, not surfaced to Whop.
    void sendRecoveryMessage(stored).catch((err) => {
      console.error(
        `[whopWebhook] Failed to send recovery message for payment ${stored.id}:`,
        (err as Error).message
      );
    });
  } catch (err) {
    console.error("[whopWebhook] Failed to store failed payment:", (err as Error).message);
    res.status(500).json({ error: "Failed to store failed payment record." });
  }
}

