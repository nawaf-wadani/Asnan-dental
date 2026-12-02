import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import { env } from "./env";
import { audit } from "./audit";
import { knownEmailIds, logEmailSkip, recordEmailOrder } from "./repos";
import { EMAIL_ORDER_SUBJECT, isOrderEmailSubject, parseEmailOrder } from "../../shared/emailOrder";

export interface EmailImportOutcome {
  messageId: string;
  from: string;
  subject: string;
  status: "imported" | "rejected" | "empty" | "already";
  orderId?: number;
  createdItems?: string[];
  reason?: string;
}

export interface EmailImportRun {
  checked: number;
  outcomes: EmailImportOutcome[];
  error: string | null;
}

/** Only look this far back, so the first run does not import an old backlog. */
const LOOKBACK_DAYS = 7;
/** Netlify functions have a time limit; anything left is picked up on the next run. */
const MAX_PER_RUN = 15;

function senderAllowed(from: string): boolean {
  const addr = from.toLowerCase();
  return env.orderEmailSenders.some((s) => (s.startsWith("@") ? addr.endsWith(s) : addr === s));
}

/** Rejects mail whose sender failed Gmail's own SPF/DMARC checks (a forged From address). */
function failedAuthentication(mail: ParsedMail): boolean {
  const raw = mail.headers.get("authentication-results");
  const text = (Array.isArray(raw) ? raw.join(" ") : String(raw ?? "")).toLowerCase();
  return /\b(dmarc|spf)=fail\b/.test(text);
}

function bodyText(mail: ParsedMail): string {
  if (mail.text) return mail.text;
  const html = typeof mail.html === "string" ? mail.html : "";
  return html
    .replace(/<(br|\/p|\/div|\/li|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

async function handle(messageId: string, mail: ParsedMail): Promise<EmailImportOutcome> {
  const from = (mail.from?.value?.[0]?.address ?? "").toLowerCase();
  const subject = mail.subject ?? "";
  const base = { messageId, from, subject };

  if (!from || !senderAllowed(from)) {
    const reason = `Sender ${from || "(unknown)"} is not on the allowed list`;
    await logEmailSkip(messageId, from || "unknown", subject, "rejected", { reason });
    return { ...base, status: "rejected", reason };
  }
  if (failedAuthentication(mail)) {
    const reason = "The email failed Gmail's sender check (possible forged sender)";
    await logEmailSkip(messageId, from, subject, "rejected", { reason });
    return { ...base, status: "rejected", reason };
  }

  const order = parseEmailOrder(bodyText(mail));
  if (order.lines.length === 0) {
    const reason = "No item lines found. Each item needs its own line, like: 2 | Item name";
    await logEmailSkip(messageId, from, subject, "empty", { reason, skipped: order.skipped });
    return { ...base, status: "empty", reason };
  }

  const result = await recordEmailOrder(messageId, from, subject, order);
  if (!result) return { ...base, status: "already" };
  await audit(null, "order.email_import", "order", result.orderId, {
    from,
    subject,
    lines: result.lines,
    createdItems: result.createdItems,
    restoredItems: result.restoredItems,
  });
  return { ...base, status: "imported", orderId: result.orderId, createdItems: result.createdItems };
}

/**
 * Reads recent "ASNAN ORDER" emails in the orders inbox and records each new one in Order
 * history. The mailbox is only read: nothing is marked, moved or deleted, and an email is
 * never imported twice (its Message-ID is remembered).
 */
export async function importOrderEmails(): Promise<EmailImportRun> {
  if (!env.imap.configured) {
    return { checked: 0, outcomes: [], error: "The orders mailbox is not set up (SMTP_USER / SMTP_PASS missing)" };
  }
  const client = new ImapFlow({
    host: env.imap.host,
    port: env.imap.port,
    secure: true,
    auth: { user: env.imap.user, pass: env.imap.pass },
    logger: false,
  });
  const outcomes: EmailImportOutcome[] = [];
  let checked = 0;
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000);
      const found: { uid: number; messageId: string; subject: string }[] = [];
      for await (const m of client.fetch({ since, subject: EMAIL_ORDER_SUBJECT }, { envelope: true, uid: true }, { uid: true })) {
        const subject = m.envelope?.subject ?? "";
        const messageId = m.envelope?.messageId ?? `uid-${m.uid}@${env.imap.user}`;
        if (isOrderEmailSubject(subject)) found.push({ uid: m.uid, messageId, subject });
      }
      checked = found.length;
      const known = await knownEmailIds(found.map((f) => f.messageId));
      for (const f of found.filter((x) => !known.has(x.messageId)).slice(0, MAX_PER_RUN)) {
        const msg = await client.fetchOne(String(f.uid), { source: true }, { uid: true });
        if (!msg || !msg.source) continue;
        try {
          outcomes.push(await handle(f.messageId, await simpleParser(msg.source)));
        } catch (err) {
          console.error("email order import failed for", f.messageId, err);
          outcomes.push({ messageId: f.messageId, from: "", subject: f.subject, status: "rejected", reason: "Could not be read" });
        }
      }
    } finally {
      lock.release();
    }
    return { checked, outcomes, error: null };
  } catch (err) {
    console.error("importOrderEmails failed:", err);
    const msg = err instanceof Error ? err.message : String(err);
    const hint = /auth|credentials|login/i.test(msg)
      ? " Check that IMAP is turned on for the orders mailbox and the app password is right."
      : "";
    return { checked, outcomes, error: `Could not read the orders mailbox: ${msg}.${hint}` };
  } finally {
    await client.logout().catch(() => undefined);
  }
}
