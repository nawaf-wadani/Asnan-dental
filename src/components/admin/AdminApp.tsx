import { useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, ClipboardList, Mail, Copy, RefreshCw, Package, Users as UsersIcon, ScrollText, Download, Trash2, Plus, ImagePlus } from "lucide-react";
import { PATTERSON_PHOTOS } from "@shared/pattersonPhotos";
import { compressImage } from "@/lib/photo";
import { ItemPhoto } from "@/components/ui/ItemPhoto";
import type { CatalogItem, EmailImport, Order, OrderSummary, Role, User } from "@shared/types";
import { EMAIL_ORDER_TEMPLATE } from "@shared/emailOrder";
import { CATALOG_CATEGORIES } from "@shared/catalog";
import {
  catalogApi,
  ordersApi,
  usersApi,
  statsApi,
  photosApi,
  photosFromPageApi,
  emailOrdersApi,
  ApiError,
  type AuditEntry,
  type DashboardStats,
} from "@/lib/api";
import { brandFor } from "@/lib/brand";
import { useDarkMode } from "@/lib/useDarkMode";
import { formatDate, formatDateTime } from "@/lib/format";
import { AppShell } from "@/components/AppShell";
import { useToast } from "@/components/ui/toast";
import { GlassCard, Button, Field, TextInput, ModalShell, Spinner } from "@/components/ui/primitives";

type Tab = "dashboard" | "orders" | "email" | "catalog" | "users" | "audit";

export default function AdminApp() {
  return (
    <AppShell title="Admin">
      <AdminBody />
    </AppShell>
  );
}

function AdminBody() {
  const [dark] = useDarkMode();
  const BRAND = brandFor(dark);
  const [tab, setTab] = useState<Tab>("dashboard");

  const tabs: { id: Tab; label: string; icon: typeof BarChart3 }[] = [
    { id: "dashboard", label: "Dashboard", icon: BarChart3 },
    { id: "orders", label: "Orders", icon: ClipboardList },
    { id: "email", label: "Email orders", icon: Mail },
    { id: "catalog", label: "Catalog", icon: Package },
    { id: "users", label: "Users", icon: UsersIcon },
    { id: "audit", label: "Audit", icon: ScrollText },
  ];

  return (
    <div className="space-y-4">
      <div className="flex gap-1 overflow-x-auto">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className="h-9 px-3 rounded-full text-xs font-semibold flex items-center gap-1.5 flex-shrink-0"
            style={{ background: tab === id ? BRAND.primary : "transparent", color: tab === id ? "#fff" : BRAND.muted, border: `1px solid ${tab === id ? BRAND.primary : BRAND.border}` }}
          >
            <Icon size={13} /> {label}
          </button>
        ))}
      </div>

      {tab === "dashboard" && <DashboardTab BRAND={BRAND} />}
      {tab === "orders" && <OrdersTab BRAND={BRAND} />}
      {tab === "email" && <EmailOrdersTab BRAND={BRAND} />}
      {tab === "catalog" && <CatalogTab BRAND={BRAND} />}
      {tab === "users" && <UsersTab BRAND={BRAND} />}
      {tab === "audit" && <AuditTab BRAND={BRAND} />}
    </div>
  );
}

type B = ReturnType<typeof brandFor>;

function DashboardTab({ BRAND }: { BRAND: B }) {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const toast = useToast();
  useEffect(() => {
    statsApi.dashboard().then(setStats).catch((e) => toast(e instanceof ApiError ? e.message : "Failed", "error"));
  }, [toast]);
  if (!stats) return <Spinner />;
  const cells = [
    ["Orders placed", stats.totalOrders],
    ["Units ordered", stats.totalUnits],
    ["Catalog items", stats.catalogSize],
    ["Low stock", stats.lowStock],
    ["Out of stock", stats.outOfStock],
  ] as const;
  return (
    <div className="grid grid-cols-2 gap-3">
      {cells.map(([label, value]) => (
        <GlassCard key={label} BRAND={BRAND} className="p-4 text-center">
          <div className="text-3xl font-bold" style={{ color: BRAND.primary }}>
            {value}
          </div>
          <div className="text-[10px] uppercase tracking-[0.2em] font-bold mt-1" style={{ color: BRAND.muted }}>
            {label}
          </div>
        </GlassCard>
      ))}
    </div>
  );
}

function OrdersTab({ BRAND }: { BRAND: B }) {
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<Order | null>(null);
  const toast = useToast();

  const load = () =>
    ordersApi
      .list(100)
      .then((r) => setOrders(r.orders))
      .catch((e) => toast(e instanceof ApiError ? e.message : "Failed", "error"))
      .finally(() => setLoading(false));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const remove = async (id: number) => {
    if (!window.confirm(`Delete order #${id}? This cannot be undone.`)) return;
    try {
      await ordersApi.remove(id);
      setOrders((o) => o.filter((x) => x.id !== id));
      toast(`Order #${id} deleted`, "success");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Failed", "error");
    }
  };

  const purgeOld = async () => {
    const newest = orders[0];
    if (!newest || orders.length < 2) return;
    const n = orders.length - 1;
    const ok = window.confirm(
      `Delete ${n} older order${n === 1 ? "" : "s"} and keep only order #${newest.id}?\n\nThis cannot be undone. The deleted orders disappear from Order history, and the "Frequently ordered" list starts again from the orders that are left.\n\nTip: press Export CSV first if you want a copy.`,
    );
    if (!ok) return;
    try {
      const r = await ordersApi.removeAllButLatest();
      toast(`${r.deleted} older order${r.deleted === 1 ? "" : "s"} deleted. Order #${r.keptId ?? newest.id} kept`, "success");
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Could not delete the old orders", "error");
    }
  };

  const exportCsv = () => {
    const header = "id,date,assistant,placed_by,urgency,items,email_sent,created_at";
    const lines = orders.map((o) =>
      [o.id, o.orderDate, `"${o.assistantName}"`, o.createdByEmail, o.urgency, o.itemCount, o.emailSent, o.createdAt].join(","),
    );
    const blob = new Blob([`${header}\n${lines.join("\n")}`], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `asnan-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  if (loading) return <Spinner />;
  return (
    <div className="space-y-2">
      <div className="flex gap-2 flex-wrap">
        <Button BRAND={BRAND} variant="ghost" onClick={exportCsv}>
          <Download size={14} /> Export CSV
        </Button>
        {orders.length > 1 && (
          <Button BRAND={BRAND} variant="danger" onClick={() => void purgeOld()}>
            <Trash2 size={14} /> Delete {orders.length - 1} older order{orders.length - 1 === 1 ? "" : "s"}, keep the latest
          </Button>
        )}
      </div>
      {orders.map((o) => (
        <GlassCard key={o.id} BRAND={BRAND} className="p-3 flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <div className="text-sm font-bold">
              #{o.id} · {formatDate(o.orderDate)} · {o.urgency}
            </div>
            <div className="text-[11px]" style={{ color: BRAND.muted }}>
              {o.assistantName} ({o.createdByEmail}) · {o.itemCount} items · {o.emailSent ? "emailed" : "email failed"}
            </div>
          </div>
          <button
            onClick={() => ordersApi.get(o.id).then((r) => setOpen(r.order)).catch(() => toast("Failed", "error"))}
            className="text-xs font-semibold underline"
            style={{ color: BRAND.primary }}
          >
            View
          </button>
          <a href={ordersApi.pdfUrl(o.id)} className="text-xs" style={{ color: BRAND.muted }} aria-label="Download PDF">
            <Download size={15} />
          </a>
          <button onClick={() => remove(o.id)} style={{ color: BRAND.danger }} aria-label="Delete">
            <Trash2 size={15} />
          </button>
        </GlassCard>
      ))}
      {orders.length === 0 && <p className="text-sm text-center py-8" style={{ color: BRAND.muted }}>No orders yet.</p>}

      {open && (
        <ModalShell BRAND={BRAND} title={`Order #${open.id}`} subtitle={formatDateTime(open.createdAt)} onClose={() => setOpen(null)}>
          <div className="text-xs mb-3" style={{ color: BRAND.muted }}>
            {open.assistantName} · {open.createdByEmail} · {open.urgency}
          </div>
          {open.notes && <p className="text-sm mb-3 italic">{open.notes}</p>}
          <div className="space-y-1">
            {open.lines.map((l) => (
              <div key={l.sku} className="flex justify-between text-sm">
                <span>{l.name}</span>
                <span className="font-bold">{l.qty}</span>
              </div>
            ))}
          </div>
          {open.specialRequests.length > 0 && (
            <div className="mt-3">
              <div className="text-[10px] uppercase tracking-[0.2em] font-bold" style={{ color: BRAND.muted }}>
                Special requests
              </div>
              {open.specialRequests.map((s, i) => (
                <div key={i} className="text-sm mt-1 flex gap-2">
                  <span>{s.text}</span>
                  {s.photoUrl && <img src={s.photoUrl} alt="" className="w-10 h-10 rounded object-cover" />}
                </div>
              ))}
            </div>
          )}
        </ModalShell>
      )}
    </div>
  );
}

function CatalogTab({ BRAND }: { BRAND: B }) {
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<CatalogItem | "new" | null>(null);
  const toast = useToast();

  const [dupes, setDupes] = useState<CatalogItem[][]>([]);
  const [merging, setMerging] = useState("");

  const load = () => {
    catalogApi
      .duplicates()
      .then((r) => setDupes(r.groups))
      .catch(() => setDupes([]));
    return catalogApi
      .list(true)
      .then((r) => setItems(r.items))
      .catch((e) => toast(e instanceof ApiError ? e.message : "Failed", "error"))
      .finally(() => setLoading(false));
  };

  const merge = async (group: CatalogItem[], keep: CatalogItem) => {
    const others = group.filter((g) => g.sku !== keep.sku);
    if (
      !window.confirm(
        `Keep "${keep.name}" (SKU ${keep.sku}, stock ${keep.onHand}) and remove ${others.length} duplicate${others.length === 1 ? "" : "s"}?\n\nThe stock stays at ${keep.onHand}. Counts are not added together. Past orders move over to the item you keep.`,
      )
    )
      return;
    setMerging(keep.sku);
    try {
      await catalogApi.merge(keep.sku, others.map((o) => o.sku));
      toast("Duplicates merged", "success");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Could not merge those items", "error");
    } finally {
      setMerging("");
      void load();
    }
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [onlyNew, setOnlyNew] = useState(false);
  const toCheck = items.filter((i) => i.needsReview);
  const filtered = useMemo(() => {
    const base = onlyNew ? items.filter((i) => i.needsReview) : items;
    return q.trim() ? base.filter((i) => (i.name + i.sku + (i.manufacturer ?? "")).toLowerCase().includes(q.toLowerCase())) : base;
  }, [items, q, onlyNew]);

  const [finding, setFinding] = useState("");
  const needPhoto = items.filter((i) => i.active && !i.photoUrl && !PATTERSON_PHOTOS[i.sku]);
  const lookable = needPhoto.filter((i) => /^\d{8}$/.test(i.sku));

  const findPhotos = async () => {
    const todo = lookable.map((i) => i.sku);
    if (todo.length === 0) return;
    let found = 0;
    try {
      for (let i = 0; i < todo.length; i += 20) {
        setFinding(`Looking up photos… ${Math.min(i + 20, todo.length)} of ${todo.length}`);
        const r = await photosApi.lookup(todo.slice(i, i + 20));
        found += r.found;
      }
      toast(`Found ${found} photo${found === 1 ? "" : "s"} for ${todo.length} items`, found > 0 ? "success" : "warning");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Photo lookup failed", "error");
    } finally {
      setFinding("");
      load();
    }
  };

  if (loading) return <Spinner />;
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <TextInput BRAND={BRAND} placeholder="Search catalog…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button BRAND={BRAND} onClick={() => setEditing("new")}>
          <Plus size={15} />
        </Button>
      </div>
      {(toCheck.length > 0 || onlyNew) && (
        <GlassCard BRAND={BRAND} className="p-3 flex items-center gap-3 flex-wrap" style={{ border: `1.5px solid ${BRAND.warning}` }}>
          <span className="text-sm flex-1 min-w-[200px]">
            <b>{toCheck.length}</b> item{toCheck.length === 1 ? " was" : "s were"} added automatically from emailed orders. Open each one, fix the name,
            category or photo, and press Save to mark it checked.
          </span>
          <Button BRAND={BRAND} variant="ghost" onClick={() => setOnlyNew((v) => !v)}>
            {onlyNew ? "Show all items" : "Show only these"}
          </Button>
        </GlassCard>
      )}
      {dupes.length > 0 && (
        <GlassCard BRAND={BRAND} className="p-4 space-y-3" style={{ border: `1.5px solid ${BRAND.warning}` }}>
          <div>
            <div className="text-sm font-semibold" style={{ color: BRAND.ink }}>
              {dupes.length} item{dupes.length === 1 ? " is" : "s are"} in the catalog twice
            </div>
            <p className="text-xs mt-0.5" style={{ color: BRAND.muted }}>
              Same name or same item number. Pick the one to keep. The others are removed, the kept item's stock is not changed, and past orders move over to it.
            </p>
          </div>
          {dupes.map((g) => (
            <div key={g.map((x) => x.sku).join("|")} className="rounded-xl overflow-hidden" style={{ border: `1px solid ${BRAND.borderSolid}` }}>
              {g.map((it) => (
                <div key={it.sku} className="p-2.5 flex items-center gap-3 flex-wrap" style={{ borderBottom: `1px solid ${BRAND.border}`, opacity: it.active ? 1 : 0.6 }}>
                  <ItemPhoto sku={it.sku} photoUrl={it.photoUrl} size={40} />
                  <div className="flex-1 min-w-[160px]">
                    <div className="text-sm font-semibold">{it.name}</div>
                    <div className="text-[11px]" style={{ color: BRAND.muted }}>
                      SKU {it.sku}
                      {it.itemNumber ? ` · item # ${it.itemNumber}` : ""} · stock {it.onHand}
                      {it.active ? "" : " · archived"}
                    </div>
                  </div>
                  <Button BRAND={BRAND} variant="ghost" disabled={!!merging} onClick={() => void merge(g, it)}>
                    {merging === it.sku ? "Merging…" : "Keep this one"}
                  </Button>
                </div>
              ))}
            </div>
          ))}
        </GlassCard>
      )}
      <div className="flex items-center gap-3 flex-wrap pb-1">
        <Button BRAND={BRAND} variant="ghost" disabled={!!finding || lookable.length === 0} onClick={findPhotos}>
          <ImagePlus size={15} /> {finding || `Find missing photos (${lookable.length})`}
        </Button>
        <span className="text-xs" style={{ color: BRAND.muted }}>
          {needPhoto.length} item{needPhoto.length === 1 ? "" : "s"} without a photo. The lookup works for items with an 8-digit Patterson item number; for the rest, open the item and add a picture yourself.
        </span>
      </div>
      {filtered.slice(0, 200).map((it) => (
        <GlassCard key={it.sku} BRAND={BRAND} className="p-3 flex items-center gap-3" style={{ opacity: it.active ? 1 : 0.5 }}>
          <ItemPhoto sku={it.sku} photoUrl={it.photoUrl} size={44} />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold truncate">
              {it.needsReview && (
                <span className="inline-flex items-center h-5 px-2 mr-1.5 rounded-full text-[10px] font-bold align-middle" style={{ background: BRAND.warningBg, color: BRAND.warning }}>
                  New, check
                </span>
              )}
              {it.name}
            </div>
            <div className="text-[11px]" style={{ color: BRAND.muted }}>
              {it.sku} · {it.categoryLabel} · {it.manufacturer} · stock {it.onHand}
            </div>
          </div>
          <button onClick={() => setEditing(it)} className="text-xs font-semibold underline" style={{ color: BRAND.primary }}>
            Edit
          </button>
        </GlassCard>
      ))}
      {filtered.length > 200 && <p className="text-[11px] text-center" style={{ color: BRAND.muted }}>Showing first 200 — refine your search.</p>}

      {editing && (
        <CatalogEditor
          BRAND={BRAND}
          item={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function CatalogEditor({
  BRAND,
  item,
  onClose,
  onSaved,
}: {
  BRAND: B;
  item: CatalogItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [f, setF] = useState({
    sku: item?.sku ?? "",
    name: item?.name ?? "",
    category: item?.category ?? CATALOG_CATEGORIES[0].key,
    pkg: item?.pkg ?? "",
    manufacturer: item?.manufacturer ?? "",
    supplier: item?.supplier ?? "Patterson",
    itemNumber: item?.itemNumber ?? "",
    onHand: item?.onHand ?? 0,
    reorderThreshold: item?.reorderThreshold ?? 1,
  });
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState<string | null>(item?.photoUrl ?? null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState("");
  const [getting, setGetting] = useState(false);

  const getPhoto = async () => {
    const url = link.trim();
    if (!url) return;
    setGetting(true);
    try {
      const r = await photosFromPageApi.fromPage(url);
      setPhoto(r.imageUrl);
      toast("Photo found. Check the preview, then save.", "success");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Could not get a photo from that link", "error");
    } finally {
      setGetting(false);
    }
  };

  const upload = async (file?: File) => {
    if (!file) return;
    try {
      setPhoto(await compressImage(file));
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not use that picture", "error");
    }
  };

  const save = async () => {
    setBusy(true);
    const categoryLabel = CATALOG_CATEGORIES.find((c) => c.key === f.category)?.label ?? f.category;
    try {
      if (item) {
        // Leave the stock count out unless it was changed here, so saving a photo or a name
        // never overwrites units that were received or counted in the meantime.
        const { onHand, ...rest } = f;
        await catalogApi.update(item.sku, {
          ...rest,
          ...(onHand !== item.onHand ? { onHand } : {}),
          ...(item.needsReview ? { needsReview: false } : {}),
          categoryLabel,
          photoUrl: photo,
        });
      } else {
        await catalogApi.create({ ...f, categoryLabel, photoUrl: photo });
      }
      toast("Saved", "success");
      onSaved();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Save failed", "error");
    } finally {
      setBusy(false);
    }
  };

  const archive = async () => {
    if (!item || !window.confirm(`Archive "${item.name}"? It disappears from ordering and inventory but is kept and can be restored.`)) return;
    try {
      await catalogApi.archive(item.sku);
      toast("Item archived", "success");
      onSaved();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Failed", "error");
    }
  };

  return (
    <ModalShell
      BRAND={BRAND}
      title={item ? "Edit item" : "New catalog item"}
      onClose={onClose}
      footer={
        <div className="flex gap-2">
          {item && item.active === false ? (
            <Button
              BRAND={BRAND}
              onClick={async () => {
                try {
                  await catalogApi.restore(item.sku);
                  toast("Item restored", "success");
                  onSaved();
                } catch (e) {
                  toast(e instanceof ApiError ? e.message : "Failed", "error");
                }
              }}
            >
              Restore
            </Button>
          ) : item ? (
            <Button BRAND={BRAND} variant="danger" onClick={archive}>
              Archive
            </Button>
          ) : null}
          <Button BRAND={BRAND} full disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex items-start gap-3">
          <ItemPhoto sku={f.sku} photoUrl={photo} size={76} />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="text-sm font-medium" style={{ color: BRAND.ink }}>
              Photo
            </div>
            <div className="flex gap-2">
              <TextInput
                BRAND={BRAND}
                placeholder="Link to a product page or picture, from any website"
                aria-label="Link to a product page or picture"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void getPhoto();
                  }
                }}
              />
              <button
                type="button"
                disabled={getting || !link.trim()}
                onClick={() => void getPhoto()}
                className="h-11 px-4 rounded-xl text-sm font-semibold text-white disabled:opacity-40 whitespace-nowrap"
                style={{ background: BRAND.primaryDark }}
              >
                {getting ? "Getting…" : "Get photo"}
              </button>
            </div>
            <a
              href={`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(f.name || "")}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-xs underline"
              style={{ color: BRAND.primaryDark }}
            >
              Search the web for this item
            </a>
            <div className="flex gap-2 flex-wrap">
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="h-10 px-4 rounded-xl text-sm font-medium flex items-center gap-1.5"
                style={{ border: `1px solid ${BRAND.borderSolid}`, color: BRAND.ink }}
              >
                <ImagePlus size={15} /> Upload a picture
              </button>
              {photo && (
                <button type="button" onClick={() => setPhoto(null)} className="h-10 px-4 rounded-xl text-sm font-medium" style={{ color: BRAND.muted }}>
                  Remove photo
                </button>
              )}
            </div>
          </div>
        </div>
        <Field BRAND={BRAND} label="SKU" required>
          <TextInput BRAND={BRAND} value={f.sku} disabled={!!item} onChange={(e) => setF({ ...f, sku: e.target.value })} />
        </Field>
        <Field BRAND={BRAND} label="Name" required>
          <TextInput BRAND={BRAND} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field BRAND={BRAND} label="Category">
          <select
            value={f.category}
            onChange={(e) => setF({ ...f, category: e.target.value })}
            className="w-full h-11 px-3 rounded-xl text-sm outline-none"
            style={{ background: BRAND.isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)", border: `1px solid ${BRAND.border}`, color: BRAND.ink }}
          >
            {CATALOG_CATEGORIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field BRAND={BRAND} label="Pack size">
            <TextInput BRAND={BRAND} value={f.pkg} onChange={(e) => setF({ ...f, pkg: e.target.value })} />
          </Field>
          <Field BRAND={BRAND} label="Manufacturer">
            <TextInput BRAND={BRAND} value={f.manufacturer} onChange={(e) => setF({ ...f, manufacturer: e.target.value })} />
          </Field>
          <Field BRAND={BRAND} label="Supplier">
            <TextInput BRAND={BRAND} value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} />
          </Field>
          <Field BRAND={BRAND} label="Supplier item #">
            <TextInput BRAND={BRAND} value={f.itemNumber} onChange={(e) => setF({ ...f, itemNumber: e.target.value })} />
          </Field>
          <Field BRAND={BRAND} label="On hand">
            <TextInput BRAND={BRAND} type="number" value={f.onHand} onChange={(e) => setF({ ...f, onHand: parseInt(e.target.value, 10) || 0 })} />
          </Field>
          <Field BRAND={BRAND} label="Reorder at">
            <TextInput BRAND={BRAND} type="number" value={f.reorderThreshold} onChange={(e) => setF({ ...f, reorderThreshold: parseInt(e.target.value, 10) || 0 })} />
          </Field>
        </div>
      </div>
    </ModalShell>
  );
}

function UsersTab({ BRAND }: { BRAND: B }) {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const toast = useToast();

  const load = () =>
    usersApi
      .list()
      .then((r) => setUsers(r.users))
      .catch((e) => toast(e instanceof ApiError ? e.message : "Failed", "error"))
      .finally(() => setLoading(false));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const patch = async (id: number, p: Parameters<typeof usersApi.update>[1], label: string) => {
    try {
      await usersApi.update(id, p);
      toast(label, "success");
      load();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Failed", "error");
    }
  };

  if (loading) return <Spinner />;
  return (
    <div className="space-y-2">
      <Button BRAND={BRAND} onClick={() => setCreating(true)}>
        <Plus size={15} /> Add user
      </Button>
      {users.map((u) => (
        <GlassCard key={u.id} BRAND={BRAND} className="p-3" style={{ opacity: u.active ? 1 : 0.5 }}>
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold">
                {u.displayName} <span className="text-[10px] uppercase px-1.5 py-0.5 rounded" style={{ background: `${BRAND.primary}22`, color: BRAND.primary }}>{u.role}</span>
              </div>
              <div className="text-[11px]" style={{ color: BRAND.muted }}>
                {u.email} {!u.active && "· disabled"}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 mt-2 text-[11px] font-semibold">
            <button style={{ color: BRAND.primary }} onClick={() => patch(u.id, { role: u.role === "admin" ? "assistant" : "admin" }, "Role changed")}>
              Make {u.role === "admin" ? "assistant" : "admin"}
            </button>
            <button style={{ color: BRAND.primary }} onClick={() => patch(u.id, { active: !u.active }, u.active ? "Disabled" : "Enabled")}>
              {u.active ? "Disable" : "Enable"}
            </button>
            <button
              style={{ color: BRAND.primary }}
              onClick={() => {
                const pw = window.prompt(`New password for ${u.displayName} (min 8 chars)`);
                if (pw && pw.length >= 8) patch(u.id, { newPassword: pw }, "Password reset — their sessions are now signed out");
                else if (pw != null) toast("Password too short", "warning");
              }}
            >
              Reset password
            </button>
          </div>
        </GlassCard>
      ))}

      {creating && (
        <NewUserModal
          BRAND={BRAND}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function NewUserModal({ BRAND, onClose, onCreated }: { BRAND: B; onClose: () => void; onCreated: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ email: "", displayName: "", password: "", role: "assistant" as Role });
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (f.password.length < 8) return toast("Password must be at least 8 characters", "warning");
    setBusy(true);
    try {
      await usersApi.create(f);
      toast("User created", "success");
      onCreated();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Failed", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <ModalShell BRAND={BRAND} title="Add user" onClose={onClose} footer={<Button BRAND={BRAND} full disabled={busy} onClick={create}>{busy ? "Creating…" : "Create"}</Button>}>
      <div className="space-y-3">
        <Field BRAND={BRAND} label="Full name" required>
          <TextInput BRAND={BRAND} value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} />
        </Field>
        <Field BRAND={BRAND} label="Email" required>
          <TextInput BRAND={BRAND} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        </Field>
        <Field BRAND={BRAND} label="Temporary password" required hint="Min 8 characters. They cannot reset it themselves — you do.">
          <TextInput BRAND={BRAND} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        </Field>
        <Field BRAND={BRAND} label="Role">
          <select
            value={f.role}
            onChange={(e) => setF({ ...f, role: e.target.value as Role })}
            className="w-full h-11 px-3 rounded-xl text-sm outline-none"
            style={{ background: BRAND.isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)", border: `1px solid ${BRAND.border}`, color: BRAND.ink }}
          >
            <option value="assistant">Assistant</option>
            <option value="admin">Admin</option>
          </select>
        </Field>
      </div>
    </ModalShell>
  );
}

function AuditTab({ BRAND }: { BRAND: B }) {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const toast = useToast();
  useEffect(() => {
    statsApi
      .audit(150)
      .then((r) => setEntries(r.entries))
      .catch((e) => toast(e instanceof ApiError ? e.message : "Failed", "error"))
      .finally(() => setLoading(false));
  }, [toast]);
  if (loading) return <Spinner />;
  return (
    <div className="space-y-1.5">
      {entries.map((e) => (
        <div key={e.id} className="text-[11px] px-3 py-2 rounded-lg" style={{ background: BRAND.glass, border: `1px solid ${BRAND.glassBorder}` }}>
          <span style={{ color: BRAND.muted }}>{formatDateTime(e.at)}</span> — <strong>{e.actor_email}</strong> {e.action}{" "}
          <span style={{ color: BRAND.muted }}>
            {e.entity}
            {e.entity_id ? ` #${e.entity_id}` : ""}
          </span>
        </div>
      ))}
      {entries.length === 0 && <p className="text-sm text-center py-8" style={{ color: BRAND.muted }}>No audit entries yet.</p>}
    </div>
  );
}

/** Orders placed elsewhere (e.g. by the Grok bot) and emailed to the orders inbox. */
function EmailOrdersTab({ BRAND }: { BRAND: B }) {
  const toast = useToast();
  const [status, setStatus] = useState<{ mailbox: string | null; senders: string[]; imports: EmailImport[] } | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    emailOrdersApi
      .status()
      .then(setStatus)
      .catch((e) => toast(e instanceof ApiError ? e.message : "Could not load email orders", "error"));
  }, [toast]);

  const checkNow = async () => {
    setChecking(true);
    try {
      const r = await emailOrdersApi.checkNow();
      setStatus({ mailbox: r.mailbox, senders: r.senders, imports: r.imports });
      const added = r.outcomes.filter((o) => o.status === "imported");
      if (r.error) toast(r.error, "error");
      else if (added.length) toast(`${added.length} order${added.length === 1 ? "" : "s"} added to Order history`, "success");
      else toast("No new order emails", "info");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "Could not check the inbox", "error");
    } finally {
      setChecking(false);
    }
  };

  const copyTemplate = async () => {
    try {
      await navigator.clipboard.writeText(EMAIL_ORDER_TEMPLATE);
      toast("Format copied", "success");
    } catch {
      toast("Select the text and copy it yourself", "warning");
    }
  };

  if (!status) return <Spinner />;
  const pill = (s: EmailImport["status"]) =>
    s === "imported"
      ? { label: "Added", bg: BRAND.successBg, fg: BRAND.success }
      : s === "empty"
        ? { label: "No items found", bg: BRAND.warningBg, fg: BRAND.warning }
        : { label: "Not accepted", bg: `${BRAND.danger}1A`, fg: BRAND.danger };

  return (
    <div className="space-y-4">
      <GlassCard BRAND={BRAND} className="p-4 space-y-3">
        <div className="flex items-start gap-3 flex-wrap">
          <div className="flex-1 min-w-[220px]">
            <div className="text-sm font-semibold">Orders by email</div>
            <p className="text-xs mt-1" style={{ color: BRAND.muted }}>
              After an order is placed, send a summary to <b>{status.mailbox ?? "the orders mailbox (not set up)"}</b> with the subject{" "}
              <b>ASNAN ORDER</b>. Every 15 minutes the app adds it to Order history (Inventory → Order history) so it can be received. Anything not in the
              inventory yet is added as a new item in “Other / New items” and marked <b>New, check</b> in Catalog. Nothing is sent to a supplier.
            </p>
          </div>
          <Button BRAND={BRAND} disabled={checking || !status.mailbox} onClick={checkNow}>
            <RefreshCw size={14} /> {checking ? "Checking…" : "Check inbox now"}
          </Button>
        </div>
        <div className="text-xs" style={{ color: BRAND.muted }}>
          Accepted senders: {status.senders.length ? status.senders.join(", ") : "none"}. Change this with the ORDER_EMAIL_SENDERS setting in Netlify.
        </div>
      </GlassCard>

      <GlassCard BRAND={BRAND} className="p-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-semibold">Format to give Grok</div>
          <Button BRAND={BRAND} variant="ghost" onClick={copyTemplate}>
            <Copy size={14} /> Copy
          </Button>
        </div>
        <pre className="text-xs p-3 rounded-xl overflow-x-auto whitespace-pre-wrap" style={{ background: BRAND.surfaceSolid, border: `1px solid ${BRAND.borderSolid}`, color: BRAND.ink }}>
          {EMAIL_ORDER_TEMPLATE}
        </pre>
        <p className="text-xs" style={{ color: BRAND.muted }}>
          One item per line: quantity | name | item number | supplier | photo link. Only quantity and name are needed. Items are matched by item number
          first, then by name.
        </p>
      </GlassCard>

      <div className="space-y-2">
        <div className="text-sm font-semibold">Latest emails</div>
        {status.imports.length === 0 && (
          <p className="text-xs" style={{ color: BRAND.muted }}>
            No order emails yet.
          </p>
        )}
        {status.imports.map((im) => {
          const p = pill(im.status);
          const created = (im.detail.createdItems as string[] | undefined) ?? [];
          const reason = im.detail.reason as string | undefined;
          return (
            <GlassCard key={im.id} BRAND={BRAND} className="p-3 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center h-6 px-2.5 rounded-full text-[11px] font-semibold" style={{ background: p.bg, color: p.fg }}>
                  {p.label}
                </span>
                <span className="text-sm font-medium">{im.orderId ? `Order #${im.orderId}` : im.subject || "(no subject)"}</span>
                <span className="text-[11px] ml-auto" style={{ color: BRAND.muted }}>
                  {formatDateTime(im.createdAt)}
                </span>
              </div>
              <div className="text-[11px]" style={{ color: BRAND.muted }}>
                From {im.fromEmail}
                {created.length ? ` · new items: ${created.join(", ")}` : ""}
                {reason ? ` · ${reason}` : ""}
              </div>
            </GlassCard>
          );
        })}
      </div>
    </div>
  );
}
