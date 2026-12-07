import { notFound } from "next/navigation";
import { MARCA } from "@/lib/marca";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { getPermisos, requirePagePermiso } from "@/lib/auth/profile";
import { mxHoy, rangoUTC } from "@/lib/caja-range";
import { SURTIDO_COLS, conSurtido, surtidoTexto, type SurtidoInfo } from "@/modules/surtido/info";
import { getTiendaInfo } from "@/modules/config/lib";
import { encabezadoTicket, terminosGarantia } from "@/lib/tienda-info";
import type { VentaLista } from "@/modules/sales/VentasView";
import { MisVentasView, type NotaFila, type PorVendedor } from "@/modules/sales/MisVentasView";

// Ruli: what each seller SOLD — contado and crédito alike, counted the day the
// note is made, minus returns. (/ventas, now "Caja", is money that came in.)
// "Del equipo": every seller's notes for today or yesterday, without the
// colleagues' amounts, to cover someone who didn't come in.

type Row = VentaLista &
  SurtidoInfo & {
    status: string;
    sold_by: string | null;
    en_camino_at: string | null;
    entregada_at: string | null;
    surtidor_id?: string | null;
    surtida_por?: string | null;
  };

const COLS = `id, status, total_cents, payment_method, customer_name, pidio_nombre, pidio_telefono, canal, ${SURTIDO_COLS}, en_camino_at, entregada_at, created_at, settled_at, sold_by, sale_items(product_id, qty, unit_price_cents, products(name, sku, image_url))`;

function estadoEntrega(s: Row): string | null {
  if (s.entregada_at) return "Entregada";
  if (s.en_camino_at) return "En camino";
  const t = surtidoTexto(s);
  if (t) return s.entrega === "domicilio" ? `Envío · ${t.toLowerCase()}` : t;
  return s.entrega === "domicilio" ? "Envío a domicilio" : s.entrega === "presencial" ? "Presencial" : null;
}

export default async function MisVentasPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; periodo?: string; dia?: string; vendedor?: string; venta?: string }>;
}) {
  if (MARCA.id !== "ruli") notFound();
  const sp = await searchParams;
  const userId = await requirePagePermiso("pos_vender");
  const perms = await getPermisos(userId);
  const veTodas = perms.has("admin_total") || perms.has("ventas_ver");
  const puedeDevolver = perms.has("admin_total") || perms.has("devoluciones");

  const tab = sp.tab === "equipo" ? "equipo" : "mias";
  const periodo = sp.periodo === "mes" ? "mes" : "hoy";
  const dia = sp.dia === "ayer" ? "ayer" : "hoy";
  const vendedor = veTodas ? (sp.vendedor ?? null) : userId;

  const hoy = mxHoy();
  const ayer = new Date(Date.parse(`${hoy}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const [from, to] = tab === "equipo" ? (dia === "ayer" ? [ayer, ayer] : [hoy, hoy]) : periodo === "mes" ? [`${hoy.slice(0, 8)}01`, hoy] : [hoy, hoy];
  const { startISO, endISO } = rangoUTC(from, to);

  let q = insforgeAdmin.database
    .from("sales")
    .select(COLS)
    .neq("status", "void")
    .gte("created_at", startISO)
    .lt("created_at", endISO)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (tab === "mias") q = vendedor ? q.eq("sold_by", vendedor) : q.neq("sold_by", "online");

  const [{ data }, { data: profData }, { data: custData }, tienda] = await Promise.all([
    q,
    insforgeAdmin.database.from("profiles").select("id, full_name"),
    insforgeAdmin.database
      .from("customers")
      .select("id, numero, nombre, telefono, is_system")
      .eq("is_active", true)
      .order("is_system", { ascending: false })
      .order("nombre", { ascending: true }),
    getTiendaInfo(),
  ]);
  const nombre = new Map(((profData ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name]));
  let rows = ((data ?? []) as unknown as Row[]).map((s) => conSurtido(s, (id) => nombre.get(id), userId));

  // A push or an old link may point at a note outside the period: pin it, in
  // the same scope as the list.
  const abrirId = sp.venta ?? null;
  if (abrirId && !rows.some((r) => r.id === abrirId)) {
    const { data: one } = await insforgeAdmin.database.from("sales").select(COLS).eq("id", abrirId).neq("status", "void").maybeSingle();
    const s = one as unknown as Row | null;
    if (s && (veTodas || s.sold_by === userId)) rows = [conSurtido(s, (id) => nombre.get(id), userId), ...rows];
  }

  // Returns on the listed notes (tag per row), and returns made in the period
  // (what the tiles subtract), in the seller's scope.
  const ids = rows.map((r) => r.id);
  const [{ data: devFilas }, { data: devPeriodo }] = await Promise.all([
    ids.length
      ? insforgeAdmin.database.from("devoluciones").select("sale_id, monto_cents").in("sale_id", ids)
      : Promise.resolve({ data: [] }),
    tab === "mias"
      ? insforgeAdmin.database.from("devoluciones").select("monto_cents, sales(sold_by)").gte("created_at", startISO).lt("created_at", endISO)
      : Promise.resolve({ data: [] }),
  ]);
  const devPorSale = new Map<string, number>();
  for (const d of (devFilas ?? []) as { sale_id: string; monto_cents: number }[])
    devPorSale.set(d.sale_id, (devPorSale.get(d.sale_id) ?? 0) + d.monto_cents);

  const notas: NotaFila[] = rows.map((s) => {
    const visible = veTodas || s.sold_by === userId;
    const credito = s.status === "pending" || !!s.settled_at;
    return {
      id: s.id,
      created_at: s.created_at,
      cliente: s.customer_name ?? "Mostrador",
      vendedor: s.sold_by === "online" ? "En línea" : s.sold_by === userId ? "Tú" : (nombre.get(s.sold_by ?? "") ?? "—"),
      mia: s.sold_by === userId,
      credito,
      pendiente: s.status === "pending",
      total_cents: visible ? s.total_cents : null,
      devuelto_cents: visible ? (devPorSale.get(s.id) ?? 0) : 0,
      entrega: estadoEntrega(s),
      piezas: (s.sale_items ?? []).map((i) => ({ nombre: i.products?.name ?? "Pieza", sku: i.products?.sku ?? null, qty: Number(i.qty) })),
      // The full sale (prices included) only to who may see its amount.
      venta: visible ? (s as VentaLista) : null,
    };
  });

  // Tiles and the dueño's per-seller table: only notes made in the period.
  const delPeriodo = rows.filter((r) => r.created_at >= startISO && r.created_at < endISO && r.sold_by !== "online");
  const devs = ((devPeriodo ?? []) as unknown as { monto_cents: number; sales: { sold_by: string | null } | null }[]).filter(
    (d) => d.sales?.sold_by && d.sales.sold_by !== "online" && (!vendedor || d.sales.sold_by === vendedor),
  );
  const porVendedor = new Map<string, PorVendedor>();
  const fila = (id: string) =>
    porVendedor.get(id) ?? porVendedor.set(id, { id, nombre: nombre.get(id) ?? "—", notas: 0, vendido: 0, devoluciones: 0 }).get(id)!;
  for (const r of delPeriodo) {
    const f = fila(r.sold_by ?? "");
    f.notas += 1;
    f.vendido += r.total_cents;
  }
  for (const d of devs) fila(d.sales!.sold_by!).devoluciones += d.monto_cents;

  const credito = delPeriodo.filter((r) => r.status === "pending" || r.settled_at);
  const vendidoCents = delPeriodo.reduce((a, r) => a + r.total_cents, 0);
  const creditoCents = credito.reduce((a, r) => a + r.total_cents, 0);
  const devCents = devs.reduce((a, d) => a + d.monto_cents, 0);

  const vendedores = veTodas
    ? ((profData ?? []) as { id: string; full_name: string | null }[])
        .filter((p) => porVendedor.has(p.id) || p.id === vendedor)
        .map((p) => ({ id: p.id, nombre: p.full_name ?? "—" }))
    : [];

  return (
    <MisVentasView
      tab={tab}
      periodo={periodo}
      dia={dia}
      vendedor={vendedor}
      veTodas={veTodas}
      puedeDevolver={puedeDevolver}
      abrirId={abrirId}
      notas={notas}
      resumen={{
        vendidoCents,
        creditoCents,
        contadoCents: vendidoCents - creditoCents,
        notas: delPeriodo.length,
        notasCredito: credito.length,
        devCents,
        devCount: devs.length,
      }}
      porVendedor={veTodas && !vendedor ? [...porVendedor.values()].sort((a, b) => b.vendido - a.vendido) : []}
      vendedores={vendedores}
      customers={(custData ?? []) as { id: string; nombre: string; telefono: string; is_system: boolean }[]}
      ticketTienda={{ encabezado: encabezadoTicket(tienda), garantia: terminosGarantia(tienda) }}
    />
  );
}
