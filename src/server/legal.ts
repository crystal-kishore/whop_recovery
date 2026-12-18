import type { Request, Response } from "express";

/**
 * Public privacy policy (GET /privacy) and terms of service (GET /terms),
 * required for the Whop App Store listing. Name, support email and
 * operator are configurable so a rename doesn't need a code change.
 *
 * DRAFT: review the wording (and fill in OPERATOR_NAME) before linking
 * these from a public listing. Not legal advice.
 */

const LAST_UPDATED = "18 December 2026";

function config() {
  return {
    productName: process.env.PRODUCT_NAME || "Whop Payment Recovery",
    supportEmail: process.env.SUPPORT_EMAIL || "snub.app@gmail.com",
    operatorName: process.env.OPERATOR_NAME || "the operator of this service",
    commissionPercent: process.env.COMMISSION_PERCENT || "15",
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderLegalPage(title: string, bodyHtml: string): string {
  const { productName } = config();
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} | ${escapeHtml(productName)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; margin: 0; background: #f5f6f8; color: #1a1a1a; }
  .container { max-width: 760px; margin: 0 auto; padding: 40px 20px 64px; line-height: 1.6; }
  h1 { font-size: 26px; margin-bottom: 4px; }
  h2 { font-size: 17px; margin-top: 28px; }
  .muted { color: #666; font-size: 14px; }
  a { color: #4f46e5; }
</style>
</head>
<body>
  <div class="container">
    <p class="muted"><a href="/">&larr; ${escapeHtml(productName)}</a></p>
    <h1>${escapeHtml(title)}</h1>
    <p class="muted">Last updated: ${LAST_UPDATED}</p>
    ${bodyHtml}
  </div>
</body>
</html>`;
}

export function privacyHandler(_req: Request, res: Response): void {
  const c = config();
  const name = escapeHtml(c.productName);
  const email = escapeHtml(c.supportEmail);
  res.status(200).send(
    renderLegalPage(
      "Privacy Policy",
      `
    <p>${name} ("we") helps businesses on Whop recover failed subscription payments by reminding their members on Discord or by email. This policy explains what we collect and why. ${name} is operated by ${escapeHtml(c.operatorName)}.</p>

    <h2>What we collect</h2>
    <ul>
      <li><strong>From the business that connects or installs the app:</strong> Whop user and company IDs, name and email from Whop, and the access tokens Whop grants us.</li>
      <li><strong>About that business's members:</strong> Whop membership and payment IDs, payment status, renewal amount, Discord user ID (if the member linked Discord to Whop), and email address (used only to email members who can't be reached on Discord).</li>
      <li><strong>Activity records:</strong> which reminders we sent, when, and whether the payment was later recovered.</li>
      <li><strong>Billing:</strong> our payment processor (Dodo Payments) handles the business's card details. We never see or store full card numbers.</li>
    </ul>

    <h2>How we use it</h2>
    <ul>
      <li>To detect failed payments and send payment reminders on the business's behalf.</li>
      <li>To show the business a dashboard of failed and recovered payments.</li>
      <li>To calculate and charge our commission, which is based on recovered revenue.</li>
    </ul>
    <p>We do not sell personal data and do not use it for advertising.</p>

    <h2>Who we share it with</h2>
    <ul>
      <li>Whop and Discord, only as needed to read payment status and deliver messages.</li>
      <li>Service providers that run the product: our hosting provider, our email provider (Resend) and our payment processor (Dodo Payments).</li>
      <li>Authorities, if the law requires it.</li>
    </ul>

    <h2>How long we keep it</h2>
    <p>We keep data while the business uses the app. After a business disconnects or uninstalls, we delete its member data within 30 days, except billing records we must keep for accounting.</p>

    <h2>Your choices</h2>
    <p>Members can ask the business, or us at <a href="mailto:${email}">${email}</a>, to stop reminders or delete their data. Businesses can request deletion of their account data the same way.</p>

    <h2>Security</h2>
    <p>Access tokens and data are stored on access-restricted servers and used only to run the service.</p>

    <h2>Changes</h2>
    <p>We'll update this page when the policy changes and change the date above.</p>

    <h2>Contact</h2>
    <p><a href="mailto:${email}">${email}</a></p>
  `
    )
  );
}

export function termsHandler(_req: Request, res: Response): void {
  const c = config();
  const name = escapeHtml(c.productName);
  const email = escapeHtml(c.supportEmail);
  const pct = escapeHtml(c.commissionPercent);
  res.status(200).send(
    renderLegalPage(
      "Terms of Service",
      `
    <p>These terms apply to businesses ("you") using ${name} ("we"), operated by ${escapeHtml(c.operatorName)}.</p>

    <h2>1. The service</h2>
    <p>${name} detects failed payments in your Whop business and messages your members on Discord or by email with a link to update their payment method.</p>

    <h2>2. Your responsibilities</h2>
    <p>You confirm you're allowed to contact your members about their payments, and that your use of the service follows Whop's and Discord's terms and the law that applies to you.</p>

    <h2>3. Fees</h2>
    <p>We charge ${pct}% of revenue recovered through our reminders. A payment counts as recovered when a member's previously failed payment succeeds after we sent a reminder. Fees are charged periodically to the payment method you connect. There is no setup or monthly fee.</p>

    <h2>4. Free trials</h2>
    <p>Any free period we offer is stated when you sign up. No fees are charged during it.</p>

    <h2>5. No guarantee</h2>
    <p>We don't guarantee any amount of recovered revenue or that every message will be delivered.</p>

    <h2>6. Liability</h2>
    <p>To the extent the law allows, the service is provided "as is", and our total liability for any claim is limited to the fees you paid us in the 3 months before the claim.</p>

    <h2>7. Ending the service</h2>
    <p>You can disconnect or uninstall at any time. Fees for revenue already recovered remain due. We may suspend accounts that misuse the service.</p>

    <h2>8. Changes</h2>
    <p>We'll tell you about material changes to these terms at least 14 days before they apply.</p>

    <h2>9. Contact</h2>
    <p><a href="mailto:${email}">${email}</a></p>
  `
    )
  );
}
