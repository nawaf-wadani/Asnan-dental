import { sql, queryRaw, withTransaction, pq } from "./db";
import { HttpError } from "./http";
import type { ParsedEmailOrder } from "../../shared/emailOrder";
import type {
  CatalogItem,
  EmailImport,
  Order,
  OrderSummary,
  ReceivingLine,
  ReceivingOrder,
  Role,
  User,
} from "../../shared/types";
import type {
  CatalogCreateInput,
  CatalogUpdateInput,
  EndoOrderInput,
  PlaceOrderInput,
} from "./validation";

// ---------------------------------------------------------------- catalog ---

interface CatalogRow {
  id: number;
  sku: string;
  name: string;
  category: string;
  category_label: string;
  pkg: string | null;
  manufacturer: string | null;
  supplier: string | null;
  item_number: string | null;
  photo_url: string | null;
  on_hand: number;
  reorder_threshold: number;
  active: boolean;
  needs_review: boolean;
  source: string | null;
  updated_at: string;
}

function toCatalogItem(r: CatalogRow): CatalogItem {
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    category: r.category,
    categoryLabel: r.category_label,
    pkg: r.pkg,
    manufacturer: r.manufacturer,
    supplier: r.supplier,
    itemNumber: r.item_number,
    photoUrl: r.photo_url,
    onHand: r.on_hand,
    reorderThreshold: r.reorder_threshold,
    active: r.active,
    needsReview: !!r.needs_review,
    source: r.source ?? null,
    updatedAt: typeof r.updated_at === "string" ? r.updated_at : new Date(r.updated_at).toISOString(),
  };
}

export async function listCatalog(includeInactive = false): Promise<CatalogItem[]> {
  const rows = includeInactive
    ? await sql<CatalogRow>`SELECT * FROM catalog_items ORDER BY sort, name`
    : await sql<CatalogRow>`SELECT * FROM catalog_items WHERE active = TRUE ORDER BY sort, name`;
  return rows.map(toCatalogItem);
}

export async function getCatalogBySku(sku: string): Promise<CatalogItem | null> {
  const [row] = await sql<CatalogRow>`SELECT * FROM catalog_items WHERE sku = ${sku} LIMIT 1`;
  return row ? toCatalogItem(row) : null;
}

export async function createCatalogItem(input: CatalogCreateInput): Promise<CatalogItem> {
  const [row] = await sql<CatalogRow>`
    INSERT INTO catalog_items
      (sku, name, category, category_label, pkg, manufacturer, supplier, item_number, photo_url, on_hand, reorder_threshold)
    VALUES (
      ${input.sku}, ${input.name}, ${input.category}, ${input.categoryLabel},
      ${input.pkg ?? null}, ${input.manufacturer ?? null}, ${input.supplier ?? null},
      ${input.itemNumber ?? null}, ${input.photoUrl ?? null},
      ${input.onHand ?? 0}, ${input.reorderThreshold ?? 1}
    )
    RETURNING *`;
  return toCatalogItem(row);
}

const CATALOG_COLUMN: Record<keyof CatalogUpdateInput, string> = {
  sku: "sku",
  name: "name",
  category: "category",
  categoryLabel: "category_label",
  pkg: "pkg",
  manufacturer: "manufacturer",
  supplier: "supplier",
  itemNumber: "item_number",
  photoUrl: "photo_url",
  onHand: "on_hand",
  reorderThreshold: "reorder_threshold",
  active: "active",
  needsReview: "needs_review",
};

export async function updateCatalogItem(sku: string, patch: CatalogUpdateInput): Promise<CatalogItem | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const col = CATALOG_COLUMN[key as keyof CatalogUpdateInput];
    if (!col) continue;
    params.push(value ?? null);
    sets.push(`${col} = $${params.length}`);
  }
  if (sets.length === 0) return getCatalogBySku(sku);
  params.push(sku);
  const rows = await queryRaw<CatalogRow>(
    `UPDATE catalog_items SET ${sets.join(", ")}, updated_at = NOW() WHERE sku = $${params.length} RETURNING *`,
    params,
  );
  return rows[0] ? toCatalogItem(rows[0]) : null;
}

export async function setCatalogActive(sku: string, active: boolean): Promise<void> {
  await sql`UPDATE catalog_items SET active = ${active}, updated_at = NOW() WHERE sku = ${sku}`;
}

/** Permanent delete. Order history keeps its own copy of item name/qty, so past
 *  orders are unaffected. */
export async function deleteCatalogItem(sku: string): Promise<boolean> {
  const rows = await sql<{ sku: string }>`DELETE FROM catalog_items WHERE sku = ${sku} RETURNING sku`;
  return rows.length > 0;
}

/** Lower-case, trimmed, single-spaced, so "Gloves  Nitrile M" and "gloves nitrile m" match. */
function norm(s: string | null | undefined): string {
  return (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

export interface DuplicateHit {
  sku: string;
  name: string;
  active: boolean;
  reason: "sku" | "name" | "itemNumber";
}

/**
 * Looks for an existing catalog item (archived ones too) that is the same as a new or
 * edited one: same SKU (ignoring case), same name, or same supplier item number.
 */
export async function findDuplicateItem(
  candidate: { sku?: string | null; name?: string | null; itemNumber?: string | null },
  excludeSku?: string,
): Promise<DuplicateHit | null> {
  const sku = norm(candidate.sku);
  const name = norm(candidate.name);
  const num = norm(candidate.itemNumber);
  if (!sku && !name && !num) return null;
  const rows = await sql<CatalogRow>`SELECT * FROM catalog_items`;
  for (const r of rows) {
    if (excludeSku && r.sku === excludeSku) continue;
    const hit = (reason: DuplicateHit["reason"]): DuplicateHit => ({ sku: r.sku, name: r.name, active: r.active, reason });
    if (sku && norm(r.sku) === sku) return hit("sku");
    if (name && norm(r.name) === name) return hit("name");
    if (num && norm(r.item_number) === num) return hit("itemNumber");
  }
  return null;
}

/** Groups of catalog items that look like the same product entered more than once. */
export async function listDuplicateGroups(): Promise<CatalogItem[][]> {
  const items = (await sql<CatalogRow>`SELECT * FROM catalog_items ORDER BY sort, name`).map(toCatalogItem);
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const seen = new Map<string, number>();
  items.forEach((it, i) => {
    for (const key of [`n:${norm(it.name)}`, it.itemNumber ? `i:${norm(it.itemNumber)}` : ""]) {
      if (!key) continue;
      const j = seen.get(key);
      if (j == null) seen.set(key, i);
      else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, CatalogItem[]>();
  items.forEach((it, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), it]);
  });
  return [...groups.values()].filter((g) => g.length > 1);
}

/**
 * Folds duplicate items into one. The kept item's stock count is left exactly as it is
 * (adding the counts would double what is on the shelf). Photo, item number and other
 * details missing on the kept item are copied from the duplicates, and order history that
 * pointed at a duplicate is re-pointed at the kept item.
 */
export async function mergeCatalogItems(keepSku: string, removeSkus: string[]): Promise<{ removed: number; orderLinesMoved: number }> {
  const remove = [...new Set(removeSkus)].filter((s) => s !== keepSku);
  if (remove.length === 0) throw new HttpError(400, "Pick at least one duplicate to merge");
  return withTransaction(async (q) => {
    const { rows } = await q(`SELECT * FROM catalog_items WHERE sku = ANY($1) FOR UPDATE`, [[keepSku, ...remove]]);
    const byKey = new Map<string, any>(rows.map((r: any) => [r.sku as string, r]));
    const keeper = byKey.get(keepSku);
    if (!keeper) throw new HttpError(404, "The item you chose to keep was not found");
    if (remove.some((s) => !byKey.has(s))) throw new HttpError(404, "One of the duplicates no longer exists. Reload and try again");

    for (const col of ["photo_url", "item_number", "manufacturer", "supplier", "pkg"]) {
      if (keeper[col]) continue;
      const donor = remove.map((s) => byKey.get(s)).find((r) => r[col]);
      if (donor) await q(`UPDATE catalog_items SET ${col} = $1, updated_at = NOW() WHERE sku = $2`, [donor[col], keepSku]);
    }
    if (!keeper.active && remove.some((s) => byKey.get(s).active)) {
      await q(`UPDATE catalog_items SET active = TRUE, updated_at = NOW() WHERE sku = $1`, [keepSku]);
    }
    const moved = await q(`UPDATE order_items SET sku = $1 WHERE sku = ANY($2) RETURNING id`, [keepSku, remove]);
    await q(`DELETE FROM catalog_items WHERE sku = ANY($1)`, [remove]);
    return { removed: remove.length, orderLinesMoved: moved.rows.length };
  });
}

export async function adjustInventory(
  sku: string,
  change: { onHand?: number; reorderThreshold?: number; delta?: number },
): Promise<CatalogItem | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (change.onHand != null) {
    params.push(change.onHand);
    sets.push(`on_hand = $${params.length}`);
  }
  if (change.delta != null) {
    params.push(change.delta);
    sets.push(`on_hand = GREATEST(0, on_hand + $${params.length})`);
  }
  if (change.reorderThreshold != null) {
    params.push(change.reorderThreshold);
    sets.push(`reorder_threshold = $${params.length}`);
  }
  if (sets.length === 0) return getCatalogBySku(sku);
  params.push(sku);
  const rows = await queryRaw<CatalogRow>(
    `UPDATE catalog_items SET ${sets.join(", ")}, updated_at = NOW() WHERE sku = $${params.length} RETURNING *`,
    params,
  );
  return rows[0] ? toCatalogItem(rows[0]) : null;
}

// ------------------------------------------------------------------ users ---

interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  role: Role;
  display_name: string;
  active: boolean;
  token_version: number;
  created_at: string;
}

function toUser(r: UserRow): User {
  return {
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    role: r.role,
    active: r.active,
    createdAt: typeof r.created_at === "string" ? r.created_at : new Date(r.created_at).toISOString(),
  };
}

export async function listUsers(): Promise<User[]> {
  const rows = await sql<UserRow>`SELECT * FROM users ORDER BY role, display_name`;
  return rows.map(toUser);
}

export async function getUserRowByEmail(email: string): Promise<UserRow | null> {
  const [row] = await sql<UserRow>`SELECT * FROM users WHERE email = ${email.toLowerCase()} LIMIT 1`;
  return row ?? null;
}

export async function createUser(args: {
  email: string;
  passwordHash: string;
  displayName: string;
  role: Role;
}): Promise<User> {
  const [row] = await sql<UserRow>`
    INSERT INTO users (email, password_hash, display_name, role, active)
    VALUES (${args.email.toLowerCase()}, ${args.passwordHash}, ${args.displayName}, ${args.role}, TRUE)
    RETURNING *`;
  return toUser(row);
}

export async function updateUser(
  id: number,
  patch: { displayName?: string; role?: Role; active?: boolean; passwordHash?: string },
): Promise<User | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.displayName != null) {
    params.push(patch.displayName);
    sets.push(`display_name = $${params.length}`);
  }
  if (patch.role != null) {
    params.push(patch.role);
    sets.push(`role = $${params.length}`);
  }
  if (patch.active != null) {
    params.push(patch.active);
    sets.push(`active = $${params.length}`);
  }
  if (patch.passwordHash != null) {
    params.push(patch.passwordHash);
    sets.push(`password_hash = $${params.length}`);
  }
  // Any password reset or deactivation invalidates existing sessions.
  if (patch.passwordHash != null || patch.active === false) {
    sets.push(`token_version = token_version + 1`);
  }
  if (sets.length === 0) return null;
  params.push(id);
  const rows = await queryRaw<UserRow>(
    `UPDATE users SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $${params.length} RETURNING *`,
    params,
  );
  return rows[0] ? toUser(rows[0]) : null;
}

export async function countAdmins(): Promise<number> {
  const [{ count }] = await sql<{ count: string }>`SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND active = TRUE`;
  return Number(count);
}

// ----------------------------------------------------------------- orders ---

export async function placeSupplyOrder(
  user: { id: number; email: string },
  input: PlaceOrderInput,
): Promise<number> {
  return withTransaction(async (q) => {
    const itemCount =
      input.lines.reduce((s, l) => s + l.qty, 0) + input.specialRequests.length;

    const { rows } = await q(
      `INSERT INTO orders (created_by, created_by_email, assistant_name, order_date, urgency, notes, item_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [user.id, user.email, input.assistantName, input.orderDate, input.urgency, input.notes ?? "", itemCount],
    );
    const orderId = rows[0].id as number;

    if (input.lines.length) {
      // resolve catalogue metadata for each SKU
      const skus = input.lines.map((l) => l.sku);
      const { rows: catRows } = await q(
        `SELECT sku, name, pkg, manufacturer, supplier, category_label FROM catalog_items WHERE sku = ANY($1)`,
        [skus],
      );
      const meta = new Map<string, any>(catRows.map((r: any) => [r.sku, r]));

      const values: string[] = [];
      const params: unknown[] = [];
      let i = 1;
      for (const line of input.lines) {
        const m = meta.get(line.sku);
        values.push(`($${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++})`);
        params.push(
          orderId,
          line.sku,
          m?.name ?? line.sku,
          line.qty,
          m?.pkg ?? null,
          m?.manufacturer ?? null,
          m?.supplier ?? null,
          m?.category_label ?? null,
        );
      }
      await q(
        `INSERT INTO order_items (order_id, sku, name, qty, unit, manufacturer, supplier, category) VALUES ${values.join(",")}`,
        params,
      );
    }

    for (const sr of input.specialRequests) {
      await q(`INSERT INTO order_special_requests (order_id, text, photo_url) VALUES ($1, $2, $3)`, [
        orderId,
        sr.text,
        sr.photoUrl ?? null,
      ]);
    }

    return orderId;
  });
}

export async function markOrderEmailed(orderId: number, sent: boolean): Promise<void> {
  await sql`UPDATE orders SET email_sent = ${sent} WHERE id = ${orderId}`;
}

interface OrderRow {
  id: number;
  created_at: string;
  created_by_email: string;
  assistant_name: string;
  order_date: string;
  urgency: string;
  notes: string;
  item_count: number;
  email_sent: boolean;
}

function iso(v: string): string {
  return typeof v === "string" ? v : new Date(v).toISOString();
}

export async function getOrder(id: number): Promise<Order | null> {
  const [row] = await sql<OrderRow>`SELECT * FROM orders WHERE id = ${id} LIMIT 1`;
  if (!row) return null;
  const lines = await sql<{
    sku: string;
    name: string;
    qty: number;
    unit: string | null;
    manufacturer: string | null;
    supplier: string | null;
    category: string | null;
  }>`SELECT sku, name, qty, unit, manufacturer, supplier, category FROM order_items WHERE order_id = ${id} ORDER BY id`;
  const specials = await sql<{ text: string; photo_url: string | null }>`
    SELECT text, photo_url FROM order_special_requests WHERE order_id = ${id} ORDER BY id`;

  return {
    id: row.id,
    createdAt: iso(row.created_at),
    createdByEmail: row.created_by_email,
    assistantName: row.assistant_name,
    orderDate: typeof row.order_date === "string" ? row.order_date : new Date(row.order_date).toISOString().slice(0, 10),
    urgency: row.urgency as Order["urgency"],
    notes: row.notes,
    itemCount: row.item_count,
    emailSent: row.email_sent,
    lines: lines.map((l) => ({
      sku: l.sku,
      name: l.name,
      qty: l.qty,
      unit: l.unit,
      manufacturer: l.manufacturer,
      supplier: l.supplier,
      category: l.category,
    })),
    specialRequests: specials.map((s) => ({ text: s.text, photoUrl: s.photo_url })),
  };
}

export async function listOrders(opts: {
  onlyUserId?: number;
  limit: number;
  offset: number;
}): Promise<OrderSummary[]> {
  const rows = opts.onlyUserId
    ? await sql<OrderRow>`
        SELECT * FROM orders WHERE created_by = ${opts.onlyUserId}
        ORDER BY created_at DESC LIMIT ${opts.limit} OFFSET ${opts.offset}`
    : await sql<OrderRow>`
        SELECT * FROM orders ORDER BY created_at DESC LIMIT ${opts.limit} OFFSET ${opts.offset}`;
  return rows.map((row) => ({
    id: row.id,
    createdAt: iso(row.created_at),
    createdByEmail: row.created_by_email,
    assistantName: row.assistant_name,
    orderDate:
      typeof row.order_date === "string" ? row.order_date : new Date(row.order_date).toISOString().slice(0, 10),
    urgency: row.urgency,
    itemCount: row.item_count,
    emailSent: row.email_sent,
  }));
}

export async function deleteOrder(id: number): Promise<boolean> {
  const rows = await sql<{ id: number }>`DELETE FROM orders WHERE id = ${id} RETURNING id`;
  return rows.length > 0;
}

// ------------------------------------------------------------- endo orders ---

export async function placeEndoOrder(
  user: { id: number; email: string },
  input: EndoOrderInput,
): Promise<number> {
  const [row] = await sql<{ id: number }>`
    INSERT INTO endo_orders (created_by, created_by_email, dentist, order_date, urgency, payload)
    VALUES (${user.id}, ${user.email}, ${input.dentist}, ${input.orderDate}, ${input.urgency}, ${JSON.stringify(input)}::jsonb)
    RETURNING id`;
  return row.id;
}

export async function markEndoEmailed(id: number, sent: boolean): Promise<void> {
  await sql`UPDATE endo_orders SET email_sent = ${sent} WHERE id = ${id}`;
}

// ------------------------------------------------------------ stats / misc ---

export async function frequentSkus(limit: number): Promise<{ sku: string; count: number }[]> {
  const rows = await sql<{ sku: string; count: string }>`
    SELECT sku, count(*)::int AS count FROM order_items
    GROUP BY sku ORDER BY count DESC LIMIT ${limit}`;
  return rows.map((r) => ({ sku: r.sku, count: Number(r.count) }));
}

export async function dashboardStats(): Promise<{
  totalOrders: number;
  totalUnits: number;
  lowStock: number;
  outOfStock: number;
  catalogSize: number;
}> {
  const [o] = await sql<{ total_orders: string; total_units: string }>`
    SELECT
      (SELECT count(*) FROM orders)::int AS total_orders,
      (SELECT COALESCE(sum(qty), 0) FROM order_items)::int AS total_units`;
  const [c] = await sql<{ low: string; out: string; size: string }>`
    SELECT
      count(*) FILTER (WHERE active AND on_hand > 0 AND on_hand <= reorder_threshold)::int AS low,
      count(*) FILTER (WHERE active AND on_hand = 0)::int AS out,
      count(*) FILTER (WHERE active)::int AS size
    FROM catalog_items`;
  return {
    totalOrders: Number(o.total_orders),
    totalUnits: Number(o.total_units),
    lowStock: Number(c.low),
    outOfStock: Number(c.out),
    catalogSize: Number(c.size),
  };
}

export async function listAudit(limit: number, offset: number) {
  return sql<{
    id: number;
    at: string;
    actor_email: string;
    action: string;
    entity: string;
    entity_id: string | null;
    detail: unknown;
  }>`SELECT id, at, actor_email, action, entity, entity_id, detail
     FROM audit_log ORDER BY at DESC LIMIT ${limit} OFFSET ${offset}`;
}

/** The most recent order line for each item ordered in the last `days` days that has not fully arrived.
 *  `qty` is how many are still on their way. */
export async function recentlyOrdered(days: number): Promise<
  { sku: string; qty: number; orderId: number; createdAt: string; assistantName: string }[]
> {
  const rows = await sql<{
    sku: string;
    qty: number;
    order_id: number;
    created_at: string;
    assistant_name: string;
  }>`
    SELECT DISTINCT ON (oi.sku) oi.sku, (oi.qty - oi.received_qty) AS qty, o.id AS order_id, o.created_at, o.assistant_name
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.created_at > NOW() - make_interval(days => ${days})
      AND oi.received_qty < oi.qty
    ORDER BY oi.sku, o.created_at DESC`;
  return rows.map((r) => ({
    sku: r.sku,
    qty: r.qty,
    orderId: r.order_id,
    createdAt: iso(r.created_at),
    assistantName: r.assistant_name,
  }));
}

// ---------------------------------------------------------------- receiving ---

interface ReceivingOrderRow {
  id: number;
  created_at: string;
  order_date: string;
  assistant_name: string;
  created_by_email: string;
  urgency: string;
}

interface ReceivingLineRow {
  id: number;
  order_id: number;
  sku: string;
  name: string;
  manufacturer: string | null;
  photo_url: string | null;
  qty: number;
  received_qty: number;
  received_at: string | null;
  received_by: string | null;
}

function orderStatus(lines: ReceivingLine[]): ReceivingOrder["status"] {
  const got = lines.reduce((s, l) => s + l.receivedQty, 0);
  if (lines.length > 0 && lines.every((l) => l.receivedQty >= l.qty)) return "received";
  return got > 0 ? "partial" : "open";
}

async function buildReceivingOrders(orders: ReceivingOrderRow[]): Promise<ReceivingOrder[]> {
  if (orders.length === 0) return [];
  const lineRows = await pq<ReceivingLineRow>(
    `SELECT i.id, i.order_id, i.sku, i.name, i.manufacturer, c.photo_url, i.qty, i.received_qty, i.received_at, i.received_by
       FROM order_items i
       LEFT JOIN catalog_items c ON c.sku = i.sku
      WHERE i.order_id = ANY($1)
      ORDER BY i.order_id, i.id`,
    [orders.map((o) => o.id)],
  );
  const byOrder = new Map<number, ReceivingLine[]>();
  for (const l of lineRows) {
    const list = byOrder.get(l.order_id) ?? [];
    list.push({
      id: l.id,
      sku: l.sku,
      name: l.name,
      manufacturer: l.manufacturer,
      photoUrl: l.photo_url,
      qty: l.qty,
      receivedQty: l.received_qty,
      receivedAt: l.received_at ? iso(l.received_at) : null,
      receivedBy: l.received_by,
    });
    byOrder.set(l.order_id, list);
  }
  return orders.map((o) => {
    const lines = byOrder.get(o.id) ?? [];
    return {
      id: o.id,
      createdAt: iso(o.created_at),
      orderDate: typeof o.order_date === "string" ? o.order_date : new Date(o.order_date).toISOString().slice(0, 10),
      assistantName: o.assistant_name,
      createdByEmail: o.created_by_email,
      urgency: o.urgency,
      status: orderStatus(lines),
      lines,
    };
  });
}

/** Orders still to receive (any age) plus orders fully received in the last 30 days. */
export async function listReceiving(): Promise<ReceivingOrder[]> {
  const orders = await pq<ReceivingOrderRow>(
    `SELECT o.id, o.created_at, o.order_date, o.assistant_name, o.created_by_email, o.urgency
       FROM orders o
      WHERE EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id)
        AND (o.received_at IS NULL OR o.received_at > NOW() - INTERVAL '30 days')
      ORDER BY o.created_at DESC
      LIMIT 80`,
  );
  return buildReceivingOrders(orders);
}

export async function getReceivingOrder(orderId: number): Promise<ReceivingOrder | null> {
  const orders = await pq<ReceivingOrderRow>(
    `SELECT id, created_at, order_date, assistant_name, created_by_email, urgency FROM orders WHERE id = $1`,
    [orderId],
  );
  return (await buildReceivingOrders(orders))[0] ?? null;
}

/**
 * Adds received units to stock. Each item's `qty` is clamped so a line can never be
 * received beyond what was ordered, and a negative `qty` undoes an earlier receipt.
 * Returns the new on-hand count for every item whose stock changed.
 */
export async function applyReceipt(
  user: { email: string },
  orderId: number,
  items: { lineId: number; qty: number }[],
): Promise<Record<string, number>> {
  return withTransaction(async (q) => {
    const { rows: lines } = await q(
      `SELECT id, sku, qty, received_qty FROM order_items WHERE order_id = $1 FOR UPDATE`,
      [orderId],
    );
    if (lines.length === 0) throw new HttpError(404, "Order not found");
    const byId = new Map<number, { id: number; sku: string; qty: number; received_qty: number }>(lines.map((l: any) => [l.id, l]));

    const stock: Record<string, number> = {};
    for (const it of items) {
      const line = byId.get(it.lineId);
      if (!line) throw new HttpError(400, "One of those items is not part of this order");
      const delta = Math.max(-line.received_qty, Math.min(it.qty, line.qty - line.received_qty));
      if (delta === 0) continue;
      line.received_qty += delta;
      await q(
        `UPDATE order_items
            SET received_qty = $1,
                received_at = CASE WHEN $1 > 0 THEN NOW() ELSE NULL END,
                received_by = CASE WHEN $1 > 0 THEN $2 ELSE NULL END
          WHERE id = $3`,
        [line.received_qty, user.email, line.id],
      );
      const { rows: upd } = await q(
        `UPDATE catalog_items SET on_hand = GREATEST(0, on_hand + $1), updated_at = NOW() WHERE sku = $2 RETURNING sku, on_hand`,
        [delta, line.sku],
      );
      if (upd[0]) stock[upd[0].sku as string] = upd[0].on_hand as number;
    }

    const allDone = [...byId.values()].every((l) => l.received_qty >= l.qty);
    await q(`UPDATE orders SET received_at = CASE WHEN $1::boolean THEN COALESCE(received_at, NOW()) ELSE NULL END WHERE id = $2`, [allDone, orderId]);
    return stock;
  });
}

/**
 * Permanently deletes every order except the most recent one. Their items and special
 * requests go with them. Returns how many orders were deleted and which one was kept.
 */
export async function deleteAllButLatestOrder(): Promise<{ deleted: number; keptId: number | null }> {
  const deleted = await sql<{ id: number }>`
    WITH keep AS (SELECT id FROM orders ORDER BY created_at DESC, id DESC LIMIT 1)
    DELETE FROM orders WHERE id NOT IN (SELECT id FROM keep) RETURNING id`;
  const [kept] = await sql<{ id: number }>`SELECT id FROM orders ORDER BY created_at DESC, id DESC LIMIT 1`;
  return { deleted: deleted.length, keptId: kept?.id ?? null };
}

/**
 * Removes one item line from an order (admin tool for things that were added by mistake or
 * will not be delivered). Stock is not touched: units already received stay counted until
 * someone presses Undo. Keeps the order's totals and "fully received" flag correct.
 */
export async function removeOrderLine(
  lineId: number,
): Promise<{ orderId: number; name: string; qty: number; receivedQty: number } | null> {
  return withTransaction(async (q) => {
    const { rows } = await q(
      `DELETE FROM order_items WHERE id = $1 RETURNING order_id, name, qty, received_qty`,
      [lineId],
    );
    const l = rows[0];
    if (!l) return null;
    await q(`UPDATE orders SET item_count = GREATEST(0, item_count - $1) WHERE id = $2`, [l.qty, l.order_id]);
    const { rows: left } = await q(`SELECT qty, received_qty FROM order_items WHERE order_id = $1`, [l.order_id]);
    const allDone = left.length > 0 && left.every((x: { qty: number; received_qty: number }) => x.received_qty >= x.qty);
    await q(
      `UPDATE orders SET received_at = CASE WHEN $1::boolean THEN COALESCE(received_at, NOW()) ELSE NULL END WHERE id = $2`,
      [allDone, l.order_id],
    );
    return { orderId: l.order_id as number, name: l.name as string, qty: l.qty as number, receivedQty: l.received_qty as number };
  });
}

// ---------------------------------------------------------- email orders ---


const OTHER_CATEGORY = { key: "other", label: "Other / New items" };

/** Today's date at the clinic (Ontario), as YYYY-MM-DD. */
function clinicToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(new Date());
}

/** Message-IDs from the list that have already been looked at. */
export async function knownEmailIds(messageIds: string[]): Promise<Set<string>> {
  if (messageIds.length === 0) return new Set();
  const rows = await queryRaw<{ message_id: string }>(`SELECT message_id FROM email_imports WHERE message_id = ANY($1)`, [messageIds]);
  return new Set(rows.map((r) => r.message_id));
}

/** Notes an email that was not turned into an order (wrong sender, nothing readable). */
export async function logEmailSkip(
  messageId: string,
  from: string,
  subject: string,
  status: "rejected" | "empty",
  detail: Record<string, unknown>,
): Promise<void> {
  await queryRaw(
    `INSERT INTO email_imports (message_id, from_email, subject, status, detail)
     VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (message_id) DO NOTHING`,
    [messageId, from, subject.slice(0, 300), status, JSON.stringify(detail)],
  );
}

export interface EmailOrderResult {
  orderId: number;
  createdItems: string[];
  restoredItems: string[];
  lines: number;
}

/**
 * Records an order that was already placed (and described in an email) in Order history.
 * Every line is matched to the catalog by item number, then by name; anything not found is
 * added as a new item flagged for an admin to check. Returns null if this email was already
 * imported (safe to call twice for the same message).
 */
export async function recordEmailOrder(
  messageId: string,
  from: string,
  subject: string,
  order: ParsedEmailOrder,
): Promise<EmailOrderResult | null> {
  return withTransaction(async (q) => {
    const claim = await q(
      `INSERT INTO email_imports (message_id, from_email, subject, status)
       VALUES ($1, $2, $3, 'imported') ON CONFLICT (message_id) DO NOTHING RETURNING id`,
      [messageId, from, subject.slice(0, 300)],
    );
    if (claim.rows.length === 0) return null;
    const importId = claim.rows[0].id as number;

    const { rows: catalog } = await q(
      `SELECT sku, name, item_number, pkg, manufacturer, supplier, category_label, active FROM catalog_items FOR UPDATE`,
    );
    const byNumber = new Map<string, any>();
    const byName = new Map<string, any>();
    const skus = new Set<string>();
    const remember = (r: any) => {
      skus.add(norm(r.sku));
      if (!byNumber.has(norm(r.sku))) byNumber.set(norm(r.sku), r);
      if (r.item_number && !byNumber.has(norm(r.item_number))) byNumber.set(norm(r.item_number), r);
      if (!byName.has(norm(r.name))) byName.set(norm(r.name), r);
    };
    catalog.forEach(remember);

    const createdItems: string[] = [];
    const restoredItems: string[] = [];
    const lines = new Map<string, { item: any; qty: number }>();
    for (const [i, line] of order.lines.entries()) {
      let item = (line.itemNumber && byNumber.get(norm(line.itemNumber))) || byName.get(norm(line.name));
      if (!item) {
        const sku = line.itemNumber && !skus.has(norm(line.itemNumber)) ? line.itemNumber : `EM${importId}-${i + 1}`;
        const photo = line.link && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(line.link) ? line.link : null;
        const { rows } = await q(
          `INSERT INTO catalog_items
             (sku, name, category, category_label, supplier, item_number, photo_url, on_hand, reorder_threshold, needs_review, source)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 1, TRUE, 'email')
           RETURNING sku, name, item_number, pkg, manufacturer, supplier, category_label, active`,
          [sku, line.name, OTHER_CATEGORY.key, OTHER_CATEGORY.label, line.supplier, line.itemNumber, photo],
        );
        item = rows[0];
        remember(item);
        createdItems.push(item.name);
      } else if (!item.active) {
        // An archived item was ordered again, so it is in use: put it back in the lists.
        await q(`UPDATE catalog_items SET active = TRUE, updated_at = NOW() WHERE sku = $1`, [item.sku]);
        item.active = true;
        restoredItems.push(item.name);
      }
      const prev = lines.get(item.sku);
      lines.set(item.sku, { item, qty: (prev?.qty ?? 0) + line.qty });
    }

    const units = [...lines.values()].reduce((s, l) => s + l.qty, 0);
    const notes = [order.notes, `Recorded from email (${from})`].filter(Boolean).join(" · ");
    const { rows: orderRows } = await q(
      `INSERT INTO orders (created_by, created_by_email, assistant_name, order_date, urgency, notes, item_count, email_sent)
       VALUES (NULL, $1, $2, $3, $4, $5, $6, TRUE) RETURNING id`,
      [from, order.placedBy ?? "Grok (email)", clinicToday(), order.urgency, notes.slice(0, 2000), units],
    );
    const orderId = orderRows[0].id as number;

    for (const { item, qty } of lines.values()) {
      await q(
        `INSERT INTO order_items (order_id, sku, name, qty, unit, manufacturer, supplier, category)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [orderId, item.sku, item.name, qty, item.pkg ?? null, item.manufacturer ?? null, item.supplier ?? null, item.category_label ?? null],
      );
    }

    await q(`UPDATE email_imports SET order_id = $1, created_items = $2, detail = $3::jsonb WHERE id = $4`, [
      orderId,
      createdItems.length,
      JSON.stringify({ createdItems, restoredItems, skipped: order.skipped, lines: lines.size, units }),
      importId,
    ]);
    return { orderId, createdItems, restoredItems, lines: lines.size };
  });
}

export async function listEmailImports(limit = 30): Promise<EmailImport[]> {
  const rows = await queryRaw<any>(`SELECT * FROM email_imports ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows.map((r) => ({
    id: r.id,
    messageId: r.message_id,
    fromEmail: r.from_email,
    subject: r.subject,
    status: r.status,
    orderId: r.order_id,
    createdItems: r.created_items,
    detail: r.detail ?? {},
    createdAt: typeof r.created_at === "string" ? r.created_at : new Date(r.created_at).toISOString(),
  }));
}
