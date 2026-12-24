import "server-only";
import { MARCA } from "@/lib/marca";
import webpush from "web-push";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { getAsignables, getPermisos } from "@/lib/auth/profile";
import { formatMXN } from "@/lib/money";

let configured: boolean | null = null;
function configure(): boolean {
  if (configured !== null) return configured;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@fiable.app";
  configured = Boolean(pub && priv);
  if (configured) webpush.setVapidDetails(subject, pub!, priv!);
  return configured;
}

export type PushPayload = {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  /** Brand icon. sw.js is a static file and can't read MARCA, so the icon has
   *  to travel with the payload — otherwise every notification wears the other
   *  brand's logo. */
  icon?: string;
};

// Which events can notify, and the default when a user has no saved prefs.
export type NotifKind = "venta" | "fiado" | "abono" | "cancelacion" | "garantia" | "costo";

// Low-level: push to specific users' devices. Best-effort; prunes dead subs.
export async function pushToUsers(
  userIds: string[],
  payload: PushPayload,
): Promise<void> {
  if (!configure() || userIds.length === 0) return;
  const { data: subs } = await insforgeAdmin.database
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .in("user_id", userIds);
  const rows = (subs ?? []) as {
    id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }[];
  if (!rows.length) return;

  const msg = JSON.stringify({ icon: MARCA.icono, ...payload });
  await Promise.all(
    rows.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          msg,
        );
      } catch (e) {
        const code = (e as { statusCode?: number })?.statusCode;
        if (code === 404 || code === 410) {
          await insforgeAdmin.database
            .from("push_subscriptions")
            .delete()
            .eq("id", s.id);
        } else {
          console.error("web push failed:", code, (e as Error)?.message);
        }
      }
    }),
  );
}

// A quote was assigned to a vendedor — push straight to that seller so they
// know they own it. Skips self-assignment (no point pinging yourself).
export async function notifyAsignacion(
  cotizacionId: string,
  vendedorId: string | null,
  actorId: string,
): Promise<void> {
  try {
    if (!vendedorId || vendedorId === actorId) return;
    const { data } = await insforgeAdmin.database
      .from("cotizaciones")
      .select("folio, total_cents, customer_id")
      .eq("id", cotizacionId)
      .maybeSingle();
    const c = data as { folio: string; total_cents: number; customer_id: string | null } | null;
    if (!c) return;

    let cliente: string | null = null;
    if (c.customer_id) {
      const { data: cust } = await insforgeAdmin.database
        .from("customers")
        .select("nombre")
        .eq("id", c.customer_id)
        .maybeSingle();
      cliente = (cust as { nombre?: string } | null)?.nombre ?? null;
    }
    const lines = [`Total: ${formatMXN(c.total_cents)}`];
    if (cliente) lines.push(`Cliente: ${cliente}`);

    await pushToUsers([vendedorId], {
      title: `Cotización asignada · ${c.folio}`,
      body: lines.join("\n"),
      url: `/cotizaciones/${cotizacionId}`,
      tag: `cot-asig-${cotizacionId}`,
    });
  } catch (e) {
    console.error("notifyAsignacion failed:", e);
  }
}

// An unassigned quote (typically from the WhatsApp agent) — broadcast to every
// seller/encargado/admin so one of them claims it. `exclude` skips the creator.
export async function notifyCotizacionSinAsignar(
  cotizacionId: string,
  exclude?: string,
): Promise<void> {
  try {
    const { data } = await insforgeAdmin.database
      .from("cotizaciones")
      .select("folio, total_cents, customer_id, canal")
      .eq("id", cotizacionId)
      .maybeSingle();
    const c = data as
      | { folio: string; total_cents: number; customer_id: string | null; canal: string }
      | null;
    if (!c) return;

    const targets = (await getAsignables()).map((v) => v.id).filter((id) => id !== exclude);
    if (targets.length === 0) return;

    let cliente: string | null = null;
    if (c.customer_id) {
      const { data: cust } = await insforgeAdmin.database
        .from("customers")
        .select("nombre")
        .eq("id", c.customer_id)
        .maybeSingle();
      cliente = (cust as { nombre?: string } | null)?.nombre ?? null;
    }
    const origen = c.canal === "whatsapp" ? "WhatsApp" : "Nueva";
    const lines = [`Total: ${formatMXN(c.total_cents)}`];
    if (cliente) lines.push(`Cliente: ${cliente}`);
    lines.push("Tócala para asignártela.");

    await pushToUsers(targets, {
      title: `Cotización sin asignar · ${c.folio} (${origen})`,
      body: lines.join("\n"),
      url: `/cotizaciones/${cotizacionId}`,
      tag: `cot-libre-${cotizacionId}`,
    });
  } catch (e) {
    console.error("notifyCotizacionSinAsignar failed:", e);
  }
}

// A vendedor claimed an unassigned quote. Tell the admins who took it.
export async function notifyCotizacionTomada(
  cotizacionId: string,
  vendedorId: string,
): Promise<void> {
  try {
    const { data } = await insforgeAdmin.database
      .from("cotizaciones")
      .select("folio, total_cents")
      .eq("id", cotizacionId)
      .maybeSingle();
    const c = data as { folio: string; total_cents: number } | null;
    if (!c) return;

    const { data: v } = await insforgeAdmin.database
      .from("profiles")
      .select("full_name")
      .eq("id", vendedorId)
      .maybeSingle();
    const nombre = (v as { full_name?: string } | null)?.full_name ?? "Un vendedor";

    // Admins, minus the claimer (an admin claiming their own needs no ping).
    const { data: admins } = await insforgeAdmin.database
      .from("profiles")
      .select("id")
      .eq("role", "admin");
    const targets = ((admins ?? []) as { id: string }[]).map((a) => a.id).filter((id) => id !== vendedorId);
    if (targets.length === 0) return;

    await pushToUsers(targets, {
      title: `Cotización tomada · ${c.folio}`,
      body: `${nombre} tomó la cotización (${formatMXN(c.total_cents)}).`,
      url: `/cotizaciones/${cotizacionId}`,
      tag: `cot-tomada-${cotizacionId}`,
    });
  } catch (e) {
    console.error("notifyCotizacionTomada failed:", e);
  }
}

// The customer authorized a quote via the public share link. Ping the assigned
// vendedor and the creator so someone surtes/converts it. No self-exclusion —
// the actor here is the customer, not a staff user.
export async function notifyCotizacionAutorizada(cotizacionId: string): Promise<void> {
  try {
    const { data } = await insforgeAdmin.database
      .from("cotizaciones")
      .select("folio, total_cents, customer_id, vendedor_id, created_by")
      .eq("id", cotizacionId)
      .maybeSingle();
    const c = data as
      | { folio: string; total_cents: number; customer_id: string | null; vendedor_id: string | null; created_by: string }
      | null;
    if (!c) return;

    const targets = [...new Set([c.vendedor_id, c.created_by].filter(Boolean) as string[])];
    if (targets.length === 0) return;

    let cliente: string | null = null;
    if (c.customer_id) {
      const { data: cust } = await insforgeAdmin.database
        .from("customers")
        .select("nombre")
        .eq("id", c.customer_id)
        .maybeSingle();
      cliente = (cust as { nombre?: string } | null)?.nombre ?? null;
    }
    const lines = [`Total: ${formatMXN(c.total_cents)}`];
    if (cliente) lines.push(`Cliente: ${cliente}`);
    lines.push("El cliente la autorizó. Lista para surtir.");

    await pushToUsers(targets, {
      title: `Cotización autorizada · ${c.folio}`,
      body: lines.join("\n"),
      url: `/cotizaciones/${cotizacionId}`,
      tag: `cot-autoriza-${cotizacionId}`,
    });
  } catch (e) {
    console.error("notifyCotizacionAutorizada failed:", e);
  }
}

/**
 * Who hears about one kind of event.
 *
 * Asked of the role, not of the person. The old version read
 * profiles.role = 'admin' — a label from before roles were data — and then
 * filtered by a per-user preference only an admin could set. A Jefe de almacén
 * approving warranties was never going to be told one arrived.
 */
async function adminsForKind(kind: NotifKind): Promise<string[]> {
  const { data } = await insforgeAdmin.database.rpc("usuarios_a_notificar", {
    p_kind: kind,
  });
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
}

export async function notifyAdmins(
  kind: NotifKind,
  payload: PushPayload,
): Promise<void> {
  const users = await adminsForKind(kind);
  await pushToUsers(users, payload);
}

/** A supplier's ticket doesn't match our cost. The amounts go only to people who
 *  already see costs in Compras; the rest learn which order is on hold. */
export async function notifyCostoDistinto(c: {
  compraId: string;
  folio: string;
  proveedor: string;
  chat: string | null;
  piezas: string[];
  detalle: string[];
}): Promise<void> {
  const users = await adminsForKind("costo");
  const ven = await Promise.all(
    users.map(async (u) => {
      const p = await getPermisos(u);
      return p.has("admin_total") || p.has("abastecer");
    }),
  );
  const base = { title: `Costo no coincide · ${c.proveedor} ${c.folio}`, tag: `costo-${c.compraId}` };
  await Promise.all([
    pushToUsers(users.filter((_, i) => ven[i]), { ...base, body: c.detalle.join("\n"), url: `/compras/${c.compraId}` }),
    pushToUsers(users.filter((_, i) => !ven[i]), {
      ...base,
      body: `${c.piezas.join(", ")}\nEl ticket del proveedor trae otro costo. Consulta con compras.`,
      url: c.chat ? `/asesor?chat=${encodeURIComponent(c.chat)}` : "/asesor",
    }),
  ]);
}

const METODO_LABEL: Record<string, string> = {
  efectivo: "Efectivo",
  tarjeta: "Tarjeta",
  transferencia: "Transferencia",
  otro: "Otro",
};

type SaleRow = {
  total_cents: number;
  payment_method: string | null;
  customer_name: string | null;
  note: string | null;
  sold_by: string | null;
  sale_items: { qty: number; products: { name: string } | null }[];
};

async function fetchSale(saleId: string): Promise<SaleRow | null> {
  const { data } = await insforgeAdmin.database
    .from("sales")
    .select(
      "total_cents, payment_method, customer_name, note, sold_by, sale_items(qty, products(name))",
    )
    .eq("id", saleId)
    .maybeSingle();
  return (data as unknown as SaleRow | null) ?? null;
}

function productos(s: SaleRow): string {
  return (s.sale_items ?? [])
    .map((it) => `${it.qty > 1 ? `${it.qty}× ` : ""}${it.products?.name ?? "—"}`)
    .join(", ");
}

function quien(s: SaleRow): string | null {
  const c = s.customer_name && s.customer_name !== "Mostrador" ? s.customer_name : null;
  return c ?? s.note ?? null;
}

async function sellerName(soldBy: string | null): Promise<string> {
  if (!soldBy) return "";
  const { data } = await insforgeAdmin.database
    .from("profiles")
    .select("full_name")
    .eq("id", soldBy)
    .maybeSingle();
  return (data as { full_name?: string } | null)?.full_name ?? "";
}

// New sale / fiado.
export async function notifyNuevaVenta(
  saleId: string,
  tipo: "venta" | "fiado",
): Promise<void> {
  try {
    const s = await fetchSale(saleId);
    if (!s) return;
    const vendedor = await sellerName(s.sold_by);
    const total = formatMXN(s.total_cents);
    const lines = [productos(s)];
    if (tipo === "venta" && s.payment_method)
      lines.push(METODO_LABEL[s.payment_method] ?? s.payment_method);
    const q = quien(s);
    if (q) lines.push(`Cliente: ${q}`);
    if (vendedor) lines.push(`Vendió: ${vendedor}`);
    await notifyAdmins(tipo, {
      title: tipo === "fiado" ? `Nueva nota de crédito · ${total}` : `Nueva venta · ${total}`,
      body: lines.filter(Boolean).join("\n"),
      // Deep-link to the specific movement so tapping the notification opens it.
      url: tipo === "fiado" ? `/fiados?fiado=${saleId}` : `/ventas?venta=${saleId}`,
      tag: saleId,
    });
  } catch (e) {
    console.error("notifyNuevaVenta failed:", e);
  }
}

// Payment toward a fiado — reads the latest sale_pago, so it works for both a
// partial abono and a full collection (settle_loan also writes a sale_pago).
export async function notifyAbono(saleId: string): Promise<void> {
  try {
    const { data: pago } = await insforgeAdmin.database
      .from("sale_pagos")
      .select("monto_cents, metodo")
      .eq("sale_id", saleId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const p = pago as { monto_cents: number; metodo: string } | null;
    if (!p) return;

    const s = await fetchSale(saleId);
    const lines = [METODO_LABEL[p.metodo] ?? p.metodo];
    if (s) {
      const q = quien(s);
      if (q) lines.push(`Cliente: ${q}`);
      const prods = productos(s);
      if (prods) lines.push(prods);
    }
    await notifyAdmins("abono", {
      title: `Abono a nota de crédito · ${formatMXN(p.monto_cents)}`,
      body: lines.filter(Boolean).join("\n"),
      url: `/fiados?fiado=${saleId}`,
      tag: `abono-${saleId}`,
    });
  } catch (e) {
    console.error("notifyAbono failed:", e);
  }
}

// Voided sale or cancelled fiado.
export async function notifyCancelacion(
  saleId: string,
  tipo: "venta" | "fiado",
): Promise<void> {
  try {
    const s = await fetchSale(saleId);
    if (!s) return;
    const lines = [productos(s)];
    const q = quien(s);
    if (q) lines.push(`Cliente: ${q}`);
    await notifyAdmins("cancelacion", {
      title:
        tipo === "fiado"
          ? `Nota de crédito cancelada · ${formatMXN(s.total_cents)}`
          : `Venta anulada · ${formatMXN(s.total_cents)}`,
      body: lines.filter(Boolean).join("\n"),
      url: tipo === "fiado" ? `/fiados?fiado=${saleId}` : `/ventas?venta=${saleId}`,
      tag: `void-${saleId}`,
    });
  } catch (e) {
    console.error("notifyCancelacion failed:", e);
  }
}

/**
 * A warranty was reported and needs a decision.
 *
 * Deep-links to the claim itself, so tapping the notification opens what has to
 * be decided rather than a list to hunt through.
 */
export async function notifyGarantia(garantiaId: string): Promise<void> {
  try {
    const { data } = await insforgeAdmin.database
      .from("garantias_cliente")
      .select("qty, monto_cents, motivo, resolucion_propuesta, customers(nombre), products(name)")
      .eq("id", garantiaId)
      .maybeSingle();
    const g = data as unknown as {
      qty: number;
      monto_cents: number;
      motivo: string | null;
      resolucion_propuesta: string | null;
      customers: { nombre: string } | null;
      products: { name: string } | null;
    } | null;
    if (!g) return;

    const PIDE: Record<string, string> = {
      saldo: "Pide saldo a favor",
      cambio: "Se lleva otra pieza",
      devolucion: "Escalada para devolución",
    };
    const lineas = [
      `${g.qty} × ${g.products?.name ?? "Pieza"}`,
      g.customers?.nombre ? `Cliente: ${g.customers.nombre}` : null,
      g.motivo,
      g.resolucion_propuesta ? PIDE[g.resolucion_propuesta] : null,
    ];

    await notifyAdmins("garantia", {
      title: `Garantía por aprobar · ${formatMXN(g.monto_cents)}`,
      body: lineas.filter(Boolean).join("\n"),
      url: `/garantias?garantia=${garantiaId}`,
      tag: garantiaId,
    });
  } catch (e) {
    console.error("notifyGarantia failed:", e);
  }
}

/* ── Surtido (Ruli): credit notes and deliveries picked by the surtidores ── */

/** Everyone holding one role, by its slug. */
/** Users whose role explicitly grants a permiso (admin_total not included). */
export async function usuariosConPermiso(permiso: string): Promise<string[]> {
  const { data: rp } = await insforgeAdmin.database.from("role_permissions").select("role_id").eq("permiso", permiso);
  const ids = ((rp ?? []) as { role_id: string }[]).map((r) => r.role_id);
  if (!ids.length) return [];
  const { data } = await insforgeAdmin.database.from("profiles").select("id").in("role_id", ids);
  return ((data ?? []) as { id: string }[]).map((p) => p.id);
}

export async function usuariosConRol(slugs: string[]): Promise<string[]> {
  const { data: roles } = await insforgeAdmin.database.from("roles").select("id").in("slug", slugs);
  const ids = ((roles ?? []) as { id: string }[]).map((r) => r.id);
  if (!ids.length) return [];
  const { data } = await insforgeAdmin.database.from("profiles").select("id").in("role_id", ids);
  return ((data ?? []) as { id: string }[]).map((p) => p.id);
}

type NotaSurtido = {
  status: string;
  customer_name: string | null;
  sold_by: string | null;
  entrega: string | null;
  surtidor_id: string | null;
  sale_items: { qty: number }[];
};

async function notaSurtido(saleId: string): Promise<NotaSurtido | null> {
  const { data } = await insforgeAdmin.database
    .from("sales")
    .select("status, customer_name, sold_by, entrega, surtidor_id, sale_items(qty)")
    .eq("id", saleId)
    .maybeSingle();
  return (data as unknown as NotaSurtido | null) ?? null;
}

// The seller's own screen for it: a credit note lives in Notas, a sale in Ventas.
const urlVendedor = (n: NotaSurtido, saleId: string) =>
  n.status === "pending" ? `/fiados?fiado=${saleId}` : `/ventas?venta=${saleId}`;

const piezasDe = (n: NotaSurtido) => {
  const k = (n.sale_items ?? []).reduce((s, i) => s + Number(i.qty ?? 0), 0);
  return `${k} ${k === 1 ? "pieza" : "piezas"}`;
};

/**
 * A note went to picking: every surtidor hears it, the first to take it owns
 * it. Same tag on every phone, so taking it can replace the alert.
 */
export async function notifySurtidoNuevo(saleId: string, actorId: string | null): Promise<void> {
  try {
    const n = await notaSurtido(saleId);
    if (!n) return;
    const targets = (await usuariosConRol(["surtidor"])).filter((id) => id !== actorId);
    if (!targets.length) return;
    const vendedor = await sellerName(n.sold_by);
    await pushToUsers(targets, {
      title: `Nota por surtir · ${n.customer_name ?? "Mostrador"}`,
      body: [piezasDe(n), n.entrega === "domicilio" ? "Envío a domicilio" : "Presencial", vendedor && `la levantó ${vendedor}`]
        .filter(Boolean)
        .join(" · ") + ". Tómala si estás libre.",
      url: `/surtido?tab=notas&nota=${saleId}`,
      tag: `surtir-${saleId}`,
    });
  } catch (e) {
    console.error("notifySurtidoNuevo failed:", e);
  }
}

/** Surtida: back to the seller who rang it up, ready to hand over. */
export async function notifySurtida(saleId: string, actorId: string): Promise<void> {
  try {
    const n = await notaSurtido(saleId);
    if (!n?.sold_by || n.sold_by === actorId || n.sold_by === "online") return;
    const quien = await sellerName(actorId);
    await pushToUsers([n.sold_by], {
      title: `Surtida · regresa contigo`,
      body: `${n.customer_name ?? "Mostrador"} · ${piezasDe(n)}${quien ? ` · la surtió ${quien}` : ""}. Lista para entregar.`,
      url: urlVendedor(n, saleId),
      tag: `surtida-${saleId}`,
    });
  } catch (e) {
    console.error("notifySurtida failed:", e);
  }
}

/** Nobody took it in time: the seller who rang it up decides. */
export async function notifySinSurtidor(saleId: string, minutos: number): Promise<void> {
  const n = await notaSurtido(saleId);
  if (!n?.sold_by || n.sold_by === "online") return;
  await pushToUsers([n.sold_by], {
    title: `Nadie ha tomado tu nota`,
    body: `${n.customer_name ?? "Mostrador"} · ${minutos} min sin surtidor. Súrtela tú o avisa en bodega.`,
    url: urlVendedor(n, saleId),
    tag: `sin-surtidor-${saleId}`,
  });
}

/** An online credit order: every seller hears it; the first to take it owns it. */
export async function notifyPedidoOnlineCredito(saleId: string, folio: string, cliente: string): Promise<void> {
  try {
    const targets = await usuariosConRol(["vendedor", "encargado"]);
    if (!targets.length) return;
    const n = await notaSurtido(saleId);
    await pushToUsers(targets, {
      title: `Pedido en línea a crédito · ${cliente}`,
      body: `${folio}${n ? ` · ${piezasDe(n)}` : ""}. ¿Lo atiendes tú?`,
      url: `/fiados?fiado=${saleId}`,
      tag: `online-${saleId}`,
    });
  } catch (e) {
    console.error("notifyPedidoOnlineCredito failed:", e);
  }
}
