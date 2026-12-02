import type {
  CatalogItem,
  Order,
  OrderSummary,
  PlaceOrderResult,
  Role,
  SessionUser,
  User,
} from "@shared/types";
import type { CatalogCategory } from "@shared/catalog";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: init.body ? { "content-type": "application/json", ...(init.headers ?? {}) } : init.headers,
    ...init,
  });
  const isJson = res.headers.get("content-type")?.includes("application/json");
  const body = isJson ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`, body?.details);
  }
  return body as T;
}

// ---- auth ----
export const authApi = {
  me: () => request<{ user: SessionUser | null }>("/api/auth/me"),
  login: (email: string, password: string) =>
    request<{ user: SessionUser }>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => request<{ ok: true }>("/api/auth/logout", { method: "POST" }),
};

// ---- catalog ----
export const catalogApi = {
  list: (all = false) =>
    request<{ items: CatalogItem[]; categories: CatalogCategory[] }>(`/api/catalog${all ? "?all=1" : ""}`),
  create: (item: Partial<CatalogItem> & { sku: string; name: string; category: string; categoryLabel: string }) =>
    request<{ item: CatalogItem }>("/api/catalog", { method: "POST", body: JSON.stringify(item) }),
  update: (sku: string, patch: Partial<CatalogItem>) =>
    request<{ item: CatalogItem }>(`/api/catalog/${encodeURIComponent(sku)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  /** Archive (soft delete): hides the item from ordering + inventory, keeps its data. */
  archive: (sku: string) =>
    request<{ ok: true }>(`/api/catalog/${encodeURIComponent(sku)}`, { method: "DELETE" }),
  /** Bring an archived item back. */
  restore: (sku: string) =>
    request<{ item: CatalogItem }>(`/api/catalog/${encodeURIComponent(sku)}`, {
      method: "PATCH",
      body: JSON.stringify({ active: true }),
    }),
  /** Permanent delete. Past orders keep their own copy of the item. */
  remove: (sku: string) =>
    request<{ ok: true }>(`/api/catalog/${encodeURIComponent(sku)}?hard=1`, { method: "DELETE" }),
  /** Admin: groups of items that look like the same product entered twice. */
  duplicates: () => request<{ groups: CatalogItem[][] }>("/api/catalog-duplicates"),
  /** Admin: keep one item and fold the others into it. The kept item's stock is unchanged. */
  merge: (keep: string, remove: string[]) =>
    request<{ ok: true; removed: number; orderLinesMoved: number }>("/api/catalog-duplicates", {
      method: "POST",
      body: JSON.stringify({ keep, remove }),
    }),
};

// ---- inventory ----
export interface InventoryRow {
  sku: string;
  name: string;
  category: string;
  categoryLabel: string;
  manufacturer: string | null;
  supplier: string | null;
  itemNumber: string | null;
  photoUrl: string | null;
  onHand: number;
  reorderThreshold: number;
  active?: boolean;
}
export const inventoryApi = {
  list: (includeArchived = false) =>
    request<{ items: InventoryRow[] }>(`/api/inventory${includeArchived ? "?includeArchived=1" : ""}`),
  adjust: (input: { sku: string; onHand?: number; reorderThreshold?: number; delta?: number }) =>
    request<{ item: CatalogItem }>("/api/inventory", { method: "PATCH", body: JSON.stringify(input) }),
};

// ---- orders ----
export interface PlaceOrderPayload {
  assistantName: string;
  orderDate: string;
  urgency: "Routine" | "Priority" | "Urgent";
  notes?: string;
  lines: { sku: string; qty: number }[];
  specialRequests: { text: string; photoUrl: string | null }[];
}
export const ordersApi = {
  list: (limit = 50, offset = 0) =>
    request<{ orders: OrderSummary[] }>(`/api/orders?limit=${limit}&offset=${offset}`),
  get: (id: number) => request<{ order: Order }>(`/api/orders/${id}`),
  place: (payload: PlaceOrderPayload) =>
    request<PlaceOrderResult>("/api/orders", { method: "POST", body: JSON.stringify(payload) }),
  remove: (id: number) => request<{ ok: true }>(`/api/orders/${id}`, { method: "DELETE" }),
  /** Admin: permanently delete every order except the newest one. */
  removeAllButLatest: () =>
    request<{ ok: true; deleted: number; keptId: number | null }>("/api/orders?keep=latest", { method: "DELETE" }),
  pdfUrl: (id: number) => `/api/orders/${id}/pdf`,
};

// ---- endo orders ----
export interface EndoOrderPayload {
  dentist: string;
  orderDate: string;
  urgency: "Routine" | "Priority" | "Urgent";
  files: { type: string; taper: string; length: string; qty: number; code?: string }[];
  accessories: string[];
  notes?: string;
}
export const endoApi = {
  place: (payload: EndoOrderPayload) =>
    request<{ id: number; pdfBase64: string; pdfFilename: string; emailSent: boolean; emailError: string | null }>(
      "/api/endo-orders",
      { method: "POST", body: JSON.stringify(payload) },
    ),
};

// ---- users (admin) ----
export const usersApi = {
  list: () => request<{ users: User[] }>("/api/users"),
  create: (input: { email: string; password: string; displayName: string; role: Role }) =>
    request<{ user: User }>("/api/users", { method: "POST", body: JSON.stringify(input) }),
  update: (
    id: number,
    patch: { displayName?: string; role?: Role; active?: boolean; newPassword?: string },
  ) => request<{ user: User }>(`/api/users/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
};

// ---- stats ----
export interface DashboardStats {
  totalOrders: number;
  totalUnits: number;
  lowStock: number;
  outOfStock: number;
  catalogSize: number;
}
export interface FrequentItem {
  sku: string;
  name: string;
  categoryLabel: string;
  manufacturer: string | null;
  count: number;
}
export interface AuditEntry {
  id: number;
  at: string;
  actor_email: string;
  action: string;
  entity: string;
  entity_id: string | null;
  detail: unknown;
}
export const statsApi = {
  dashboard: () => request<DashboardStats>("/api/stats"),
  frequent: (limit = 12) => request<{ items: FrequentItem[] }>(`/api/frequent?limit=${limit}`),
  audit: (limit = 100, offset = 0) => request<{ entries: AuditEntry[] }>(`/api/audit?limit=${limit}&offset=${offset}`),
};

// ---- photos (admin) ----
export const photosApi = {
  /** Finds Patterson photos for up to 25 item numbers and saves them on the items. */
  lookup: (skus: string[]) =>
    request<{ found: number; notFound: string[]; skipped: string[] }>("/api/photos/lookup", {
      method: "POST",
      body: JSON.stringify({ skus }),
    }),
};

export const photosFromPageApi = {
  /** Reads a product page (or a direct picture link) on any website and returns the picture to use. */
  fromPage: (url: string) =>
    request<{ imageUrl: string; title: string | null }>("/api/photos/from-page", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),
};

export interface RecentItem {
  sku: string;
  qty: number;
  orderId: number;
  createdAt: string;
  assistantName: string;
}
export const recentApi = {
  /** The latest order line for every item ordered in the last `days` days. */
  items: (days = 14) => request<{ days: number; items: RecentItem[] }>(`/api/recent-items?days=${days}`),
};

// ---- receiving ----
import type { ReceivingOrder } from "@shared/types";
export const receivingApi = {
  list: () => request<{ orders: ReceivingOrder[] }>("/api/receiving"),
  /** Mark units as received (adds them to stock). A negative qty undoes a receipt. */
  receive: (orderId: number, items: { lineId: number; qty: number }[]) =>
    request<{ order: ReceivingOrder; stock: Record<string, number> }>("/api/receiving", {
      method: "POST",
      body: JSON.stringify({ orderId, items }),
    }),
};

export const receivingAdminApi = {
  /** Admin: take one item out of an order. Stock is not changed. */
  removeLine: (lineId: number) =>
    request<{ order: ReceivingOrder | null }>(`/api/receiving?lineId=${lineId}`, { method: "DELETE" }),
};

// ---- email orders (admin) ----
import type { EmailImport } from "@shared/types";
export interface EmailOrdersStatus {
  mailbox: string | null;
  senders: string[];
  imports: EmailImport[];
}
export interface EmailCheckResult extends EmailOrdersStatus {
  checked: number;
  outcomes: { status: "imported" | "rejected" | "empty" | "already"; orderId?: number; createdItems?: string[]; reason?: string }[];
  error: string | null;
}
export const emailOrdersApi = {
  status: () => request<EmailOrdersStatus>("/api/email-orders"),
  /** Read the orders inbox now instead of waiting for the 15-minute check. */
  checkNow: () => request<EmailCheckResult>("/api/email-orders", { method: "POST" }),
};
