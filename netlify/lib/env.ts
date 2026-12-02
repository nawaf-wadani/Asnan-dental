/**
 * Centralised, validated access to environment variables.
 * Throws a clear error at first use if a required var is missing, rather than
 * failing deep inside a request with an opaque message.
 */

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return v;
}

function optional(name: string, fallback = ""): string {
  const v = process.env[name];
  return v && v.trim() !== "" ? v : fallback;
}

export const env = {
  get authSecret(): string {
    return required("AUTH_SECRET");
  },
  get adminEmail(): string {
    return required("ADMIN_EMAIL").trim().toLowerCase();
  },
  get adminPassword(): string {
    return optional("ADMIN_PASSWORD");
  },
  get sessionHours(): number {
    const n = Number(optional("SESSION_HOURS", "12"));
    return Number.isFinite(n) && n > 0 ? n : 12;
  },
  smtp: {
    get host() {
      return optional("SMTP_HOST", "smtp.gmail.com");
    },
    get port() {
      const n = Number(optional("SMTP_PORT", "465"));
      return Number.isFinite(n) ? n : 465;
    },
    get user() {
      return required("SMTP_USER");
    },
    get pass() {
      return required("SMTP_PASS");
    },
    get from() {
      return optional("SMTP_FROM") || required("SMTP_USER");
    },
  },
  get orderEmailTo(): string[] {
    return optional("ORDER_EMAIL_TO")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  },
  get ccAssistant(): boolean {
    return optional("ORDER_EMAIL_CC_ASSISTANT", "true").toLowerCase() === "true";
  },
  get appOrigin(): string {
    return optional("APP_ORIGIN") || optional("URL") || "";
  },
  /**
   * The mailbox the order-email importer reads (IMAP). Defaults to the same Google Workspace
   * account and app password used for sending.
   */
  imap: {
    get host() {
      return optional("IMAP_HOST", "imap.gmail.com");
    },
    get port() {
      const n = Number(optional("IMAP_PORT", "993"));
      return Number.isFinite(n) ? n : 993;
    },
    get user() {
      return optional("IMAP_USER") || optional("SMTP_USER");
    },
    get pass() {
      return optional("IMAP_PASS") || optional("SMTP_PASS");
    },
    get configured(): boolean {
      return !!((process.env.IMAP_USER || process.env.SMTP_USER) && (process.env.IMAP_PASS || process.env.SMTP_PASS));
    },
  },
  /**
   * Who may send order summaries to the inbox. Comma-separated addresses, or "@domain" for a
   * whole domain. Defaults to the mailbox itself and the admin.
   */
  get orderEmailSenders(): string[] {
    const list = optional("ORDER_EMAIL_SENDERS")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (list.length) return list;
    return [optional("IMAP_USER") || optional("SMTP_USER"), optional("ADMIN_EMAIL")]
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  },
  /** True when SMTP is fully configured; lets order placement degrade gracefully. */
  get emailConfigured(): boolean {
    return !!(process.env.SMTP_USER && process.env.SMTP_PASS);
  },
};
