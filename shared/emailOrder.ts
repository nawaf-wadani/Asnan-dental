/**
 * Emailed order summaries (sent by the Grok ordering bot, or anyone allowed) that the app
 * records in Order history. Nothing here places an order with a supplier: the order has
 * already been placed; the email only tells the app what was ordered.
 *
 * Format (one item per line, fields separated by "|", only quantity and name required):
 *
 *   Subject: ASNAN ORDER
 *
 *   Placed by: Grok
 *   Urgency: Routine
 *   Notes: Patterson web order 12345
 *   2 | Nitrile Gloves Medium | 71234567 | Patterson | https://link-to-photo-or-page
 *   1 | Floss Picks Mint
 */

export const EMAIL_ORDER_SUBJECT = "ASNAN ORDER";

export const EMAIL_ORDER_TEMPLATE = `Subject: ${EMAIL_ORDER_SUBJECT}

Placed by: Grok
Urgency: Routine
Notes: (optional, e.g. supplier order number)
2 | Nitrile Gloves Medium | 71234567 | Patterson | https://photo-or-product-link
1 | Floss Picks Mint`;

export type EmailUrgency = "Routine" | "Priority" | "Urgent";

export interface EmailOrderLine {
  qty: number;
  name: string;
  itemNumber: string | null;
  supplier: string | null;
  /** https link to a photo or product page, if given. */
  link: string | null;
}

export interface ParsedEmailOrder {
  placedBy: string | null;
  urgency: EmailUrgency;
  notes: string;
  lines: EmailOrderLine[];
  /** Lines that looked like items but could not be read. */
  skipped: string[];
}

/** True for a new order email; replies and forwards ("Re:", "Fwd:") are ignored. */
export function isOrderEmailSubject(subject: string | null | undefined): boolean {
  return new RegExp(`^\\s*\\[?${EMAIL_ORDER_SUBJECT}\\b`, "i").test(subject ?? "");
}

const MAX_LINES = 200;

function clean(s: string | undefined, max: number): string | null {
  const v = (s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
}

export function parseEmailOrder(body: string): ParsedEmailOrder {
  const out: ParsedEmailOrder = { placedBy: null, urgency: "Routine", notes: "", lines: [], skipped: [] };
  for (const raw of body.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith(">")) continue;
    // Stop at a signature or the quoted earlier message.
    if (line === "--" || /^On .+ wrote:$/i.test(line) || /^-{2,}\s*Original Message/i.test(line)) break;

    const header = line.match(/^(placed by|ordered by|urgency|notes?)\s*:\s*(.*)$/i);
    if (header) {
      const key = header[1].toLowerCase();
      const val = header[2].trim();
      if (key.startsWith("placed") || key.startsWith("ordered")) out.placedBy = clean(val, 80);
      else if (key === "urgency") {
        const u = val.toLowerCase();
        out.urgency = u.startsWith("urg") ? "Urgent" : u.startsWith("pri") ? "Priority" : "Routine";
      } else out.notes = (clean(val, 1000) ?? "").toString();
      continue;
    }

    // "2 | Name | item # | supplier | link"   or   "2 x Name"   or   "- 2 | Name"
    const item = line.match(/^[-*•]?\s*(\d{1,5})\s*(?:\||x\b|×)\s*(.+)$/i);
    if (!item) continue;
    if (out.lines.length >= MAX_LINES) {
      out.skipped.push(line.slice(0, 200));
      continue;
    }
    const qty = parseInt(item[1], 10);
    const [name, itemNumber, supplier, link] = item[2].split("|").map((s) => s.trim());
    const cleanName = clean(name, 240);
    if (!cleanName || qty < 1 || qty > 9999) {
      out.skipped.push(line.slice(0, 200));
      continue;
    }
    const url = (link ?? "").trim();
    out.lines.push({
      qty,
      name: cleanName,
      itemNumber: clean(itemNumber, 120),
      supplier: clean(supplier, 120),
      link: /^https:\/\/\S{4,1990}$/i.test(url) ? url : null,
    });
  }
  return out;
}
