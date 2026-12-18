import type { Request, Response } from "express";
import { checkWhopAccess } from "../auth/whopAccess";
import { USER_TOKEN_HEADER, verifyWhopUserToken } from "../auth/whopUserToken";
import {
  getBillingLogForCreator,
  getCreatorAccountByCompanyId,
  getDashboardStats,
  getTotalBilledForCreator,
} from "../db/schema";
import { renderConnected, renderPage } from "./dashboard";

/**
 * GET /dashboard/:companyId (and deep links under it): the creator
 * dashboard as a Whop app *dashboard view*, loaded by Whop in an iframe
 * inside the creator's business dashboard.
 *
 * Identity comes from Whop, not our session cookie: Whop sends a signed
 * `x-whop-user-token` with each request; we verify it, then require the
 * viewer to be an admin of `companyId` before showing anything. The
 * standalone cookie-based /dashboard keeps working unchanged, so one
 * backend serves both the standalone site and the Whop App Store app.
 */

const COMPANY_ID_PATTERN = /^biz_[A-Za-z0-9]+$/;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderMessage(title: string, body: string, actionHtml = ""): string {
  return renderPage(`
    <div class="connect-banner">
      <p><strong>${escapeHtml(title)}</strong></p>
      <p>${escapeHtml(body)}</p>
      ${actionHtml}
    </div>
  `);
}

function setupUrlFor(companyId: string): string {
  return `/auth/whop?company_id=${encodeURIComponent(companyId)}`;
}

export async function embeddedDashboardHandler(req: Request, res: Response): Promise<void> {
  // This view is only meant to be framed by Whop.
  res.setHeader("Content-Security-Policy", "frame-ancestors https://whop.com https://*.whop.com");
  res.setHeader("Cache-Control", "no-store");

  const companyId = req.params.companyId;
  if (!companyId || !COMPANY_ID_PATTERN.test(companyId)) {
    res.status(400).send(renderMessage("Invalid link", "This page must be opened from your Whop dashboard."));
    return;
  }

  const appId = process.env.WHOP_APP_ID;
  if (!appId) {
    console.error("[embeddedDashboard] WHOP_APP_ID is not configured.");
    res.status(500).send(renderMessage("Not configured", "The app is missing its Whop app id. Please contact support."));
    return;
  }

  let userId: string;
  try {
    userId = await verifyWhopUserToken(req.get(USER_TOKEN_HEADER), appId);
  } catch (err) {
    console.error("[embeddedDashboard] User token rejected:", (err as Error).message);
    res.status(401).send(renderMessage("Open this from Whop", "Please open this app from your Whop dashboard."));
    return;
  }

  try {
    const access = await checkWhopAccess(userId, companyId);
    if (access.accessLevel !== "admin") {
      res.status(403).send(renderMessage("Admins only", "Only admins of this business can view recovery data."));
      return;
    }
  } catch (err) {
    console.error("[embeddedDashboard] Access check failed:", (err as Error).message);
    res.status(502).send(renderMessage("Something went wrong", "We couldn't confirm your access. Please try again."));
    return;
  }

  const setupUrl = setupUrlFor(companyId);
  const creatorAccount = getCreatorAccountByCompanyId(companyId);

  if (!creatorAccount) {
    res.status(200).send(
      renderMessage(
        "Finish setup to start recovering payments",
        "Connect your business once (it opens in a new tab), add our Discord bot, then come back and refresh this page.",
        `<a class="btn" href="${escapeHtml(setupUrl)}" target="_blank" rel="noopener">Start setup</a>`
      )
    );
    return;
  }

  try {
    const stats = getDashboardStats(creatorAccount.id);
    const billingLog = getBillingLogForCreator(creatorAccount.id);
    const totalBilled = getTotalBilledForCreator(creatorAccount.id);
    res.status(200).send(renderConnected(creatorAccount, stats, billingLog, totalBilled, { setupUrl }));
  } catch (err) {
    console.error("[embeddedDashboard] Failed to load dashboard stats:", (err as Error).message);
    res.status(500).send(renderMessage("Something went wrong", "We couldn't load your dashboard. Please try again."));
  }
}
