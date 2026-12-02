import type { Config } from "@netlify/functions";
import { withErrors } from "../lib/handler";
import { json, methodNotAllowed } from "../lib/http";
import { requireAdmin } from "../lib/auth";
import { env } from "../lib/env";
import { importOrderEmails } from "../lib/emailOrders";
import { listEmailImports } from "../lib/repos";
import { audit } from "../lib/audit";

/**
 * GET  /api/email-orders   (admin) Mailbox settings and the latest imported emails.
 * POST /api/email-orders   (admin) Check the orders inbox now instead of waiting for the
 *                          15-minute schedule.
 */
export default withErrors(async (req) => {
  if (req.method === "GET") {
    await requireAdmin(req);
    return json({
      mailbox: env.imap.configured ? env.imap.user : null,
      senders: env.orderEmailSenders,
      imports: await listEmailImports(30),
    });
  }

  if (req.method === "POST") {
    const admin = await requireAdmin(req);
    const run = await importOrderEmails();
    await audit(admin, "order.email_check", "email_imports", null, {
      checked: run.checked,
      imported: run.outcomes.filter((o) => o.status === "imported").length,
      error: run.error,
    });
    return json({ ...run, imports: await listEmailImports(30) });
  }

  return methodNotAllowed(["GET", "POST"]);
});

export const config: Config = {
  path: "/api/email-orders",
};
