# Listing on the Whop App Store

The same server runs the standalone site and the Whop app:

| Route | Used by | Auth |
|---|---|---|
| `/` | Standalone landing page | none |
| `/dashboard` | Standalone dashboard | `session_token` cookie (after Whop OAuth) |
| `/dashboard/:companyId` | Whop app dashboard view (iframe inside Whop) | Whop `x-whop-user-token` + admin access check |
| `/privacy`, `/terms` | Listing links | none |

## Whop developer dashboard setup
1. Open the app in the Whop developer dashboard.
2. **Base URL:** your production URL (for example the Railway URL or a custom domain).
3. **Dashboard path:** `/dashboard/[companyId]`.
4. **Permissions:** request only what the code uses and give each one its own reason (Whop rejects blank or repeated reasons).
5. Listing: icon, name (must not contain "Whop"), description, app store description, at least 2 gallery images.
6. Publish app > Submit for review.

## Environment variables
- `WHOP_APP_ID` (new, required for the dashboard view): the `app_...` id. Whop issues user tokens with this as the audience.
- `WHOP_API_KEY`: already used; also used for the admin access check.
- `PRODUCT_NAME`, `SUPPORT_EMAIL`, `OPERATOR_NAME`, `COMMISSION_PERCENT`: shown on `/privacy` and `/terms`.

## How the dashboard view works
1. Whop loads `/dashboard/biz_xxx` in an iframe and sends a signed `x-whop-user-token` JWT.
2. `src/auth/whopUserToken.ts` verifies it (ES256, issuer `urn:whopcom:exp-proxy`, audience = `WHOP_APP_ID`, keys from Whop's JWKS). This mirrors Whop's Python SDK helper because the TypeScript helper isn't in the current `@whop/sdk`.
3. `src/auth/whopAccess.ts` checks the viewer is an `admin` of that company.
4. If the company hasn't connected yet, the view shows a "Start setup" button that opens the normal OAuth flow in a new tab (third-party cookies don't work inside the iframe). Discord bot and payment method setup also open in a new tab.

## Testing
Install the app on a test business, open the developer tools (cog button) and set the environment to localhost to preview against a local server.

## App-level webhook (required for installed creators)
A webhook created under one business's Developer > Webhooks only sends that business's events. Creators who install the app from the App Store are covered only by the app's own webhook:
1. Whop developer dashboard > your app > **Webhooks** > Create webhook.
2. URL: `https://<base URL>/webhooks/whop`. Events: `payment.failed` and `payment.succeeded`.
3. Add any webhook permissions Whop asks for on the app's Permissions tab, each with its own reason.
4. Copy its signing secret into Railway as `WHOP_APP_WEBHOOK_SECRET` and redeploy. `WHOP_WEBHOOK_SECRET` keeps working for the business-level webhook.

Payments for a business that installed the app but hasn't finished setup are recorded and not sent, since there's no link, Discord lookup or billing for them yet.

## Free trial
New creators get `FREE_TRIAL_DAYS` (default 30) from when they first connect. During the trial, messages go out without a payment method, and payments that failed during the trial are never billed. Accounts that connected before this change have no trial.

## Whop login renewal
Creator access tokens are renewed with their refresh token shortly before they expire, and once more if Whop answers 401 (`src/auth/whopTokens.ts`). If renewal fails, the creator has to reconnect from the dashboard.
