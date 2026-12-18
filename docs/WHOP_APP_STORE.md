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
