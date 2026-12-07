import "server-only";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { ultimos10 } from "./cuenta";
import { conSaldo } from "./saldo-corrido";

// "Mi cuenta" in the store (Ruli): what an encargado sees of the customer's
// account, and the little a number that is not one gets instead.

export type Movimiento = {
  id: string;
  fecha: string;
  tipo: "nota" | "abono";
  titulo: string;
  detalle: string;
  /** Signed: a note adds to the debt, a payment takes from it. */
  monto_cents: number;
  /** The debt right after this movement. */
  saldo_cents: number;
};
export type Compra = {
  id: string;
  folio: string;
  fecha: string;
  piezas: string;
  total_cents: number;
  estado: string;
  pidio: string | null;
};
export type Pedido = { id: string; folio: string; fecha: string; piezas: string; estado: string };

type Venta = {
  id: string;
  total_cents: number;
  status: "pending" | "completed";
  created_at: string;
  settled_at: string | null;
  importe_cents: number | null;
  saldo_inicial: boolean;
  canal: string | null;
  pidio_nombre: string | null;
  pidio_telefono: string | null;
  sale_items: { qty: number; products: { name: string } | null }[];
  sale_pagos: { id: string; monto_cents: number; metodo: string | null; created_at: string }[];
};

const folio = (id: string) => id.replace(/-/g, "").slice(0, 8).toUpperCase();
const piezas = (v: Venta) =>
  v.sale_items.map((i) => `${i.products?.name ?? "Pieza"}${i.qty > 1 ? ` ×${i.qty}` : ""}`).join(", ");
const cuantas = (v: Venta) => {
  const n = v.sale_items.reduce((s, i) => s + i.qty, 0);
  return n === 1 ? "1 pieza" : `${n} piezas`;
};
const METODO: Record<string, string> = { efectivo: "efectivo", tarjeta: "tarjeta", transferencia: "transferencia", saldo: "saldo a favor" };

// ponytail: the last 200 sales. Past that the statement simply starts later;
// page it when a customer's history outgrows one screen.
async function ventasDe(customerId: string): Promise<Venta[]> {
  const { data } = await insforgeAdmin.database
    .from("sales")
    .select(
      "id, total_cents, status, created_at, settled_at, importe_cents, saldo_inicial, canal, pidio_nombre, pidio_telefono, sale_items(qty, products(name)), sale_pagos(id, monto_cents, metodo, created_at)",
    )
    .eq("customer_id", customerId)
    .neq("status", "void")
    .order("created_at", { ascending: false })
    .limit(200);
  return (data ?? []) as unknown as Venta[];
}

/** Statement and purchases, for an encargado. `deudaHoy` anchors the running
 *  balance: it is walked backwards from what the customer owes right now, so
 *  the top line always matches the debt even when old history is cut off. */
export async function estadoDeCuenta(
  customerId: string,
  deudaHoy: number,
): Promise<{ movimientos: Movimiento[]; compras: Compra[] }> {
  const ventas = await ventasDe(customerId);

  // A credit note is a sale that is still owed, or one that was settled later.
  // "Importe" notes are covered by cash left as guarantee: not debt.
  const eventos = ventas
    .filter((v) => v.importe_cents == null && (v.status === "pending" || v.settled_at))
    .flatMap((v) => [
      {
        id: v.id,
        fecha: v.created_at,
        tipo: "nota" as const,
        titulo: v.saldo_inicial ? "Saldo inicial" : `Nota ${folio(v.id)} · ${v.canal === "online" ? "tienda en línea" : "mostrador"}`,
        detalle: v.saldo_inicial ? "" : [cuantas(v), v.pidio_nombre].filter(Boolean).join(" · "),
        monto_cents: v.total_cents,
      },
      ...v.sale_pagos.map((p) => ({
        id: p.id,
        fecha: p.created_at,
        tipo: "abono" as const,
        titulo: `Abono${p.metodo ? ` · ${METODO[p.metodo] ?? p.metodo}` : ""}`,
        detalle: v.saldo_inicial ? "al saldo inicial" : `a la nota ${folio(v.id)}`,
        monto_cents: -p.monto_cents,
      })),
    ])
    .sort((a, b) => b.fecha.localeCompare(a.fecha))
    .slice(0, 60);

  const movimientos = conSaldo(eventos, deudaHoy);

  const compras = ventas
    .filter((v) => !v.saldo_inicial)
    .slice(0, 40)
    .map((v) => {
      const pagado = v.sale_pagos.reduce((s, p) => s + p.monto_cents, 0);
      return {
        id: v.id,
        folio: folio(v.id),
        fecha: v.created_at,
        piezas: piezas(v),
        total_cents: v.total_cents,
        estado: v.status === "pending" ? (pagado > 0 ? "A crédito · con abonos" : "A crédito · pendiente") : "Pagada",
        pidio: v.pidio_nombre,
      };
    });

  return { movimientos, compras };
}

/** Who to ask: the names on the customer's encargado numbers. */
export async function nombresEncargados(customerId: string): Promise<string[]> {
  const [{ data: c }, { data: extras }] = await Promise.all([
    insforgeAdmin.database.from("customers").select("telefono_etiqueta, telefono_encargado").eq("id", customerId).maybeSingle(),
    insforgeAdmin.database.from("customer_phones").select("etiqueta").eq("customer_id", customerId).eq("encargado", true),
  ]);
  const p = c as { telefono_etiqueta: string | null; telefono_encargado: boolean } | null;
  return [
    ...(p?.telefono_encargado && p.telefono_etiqueta ? [p.telefono_etiqueta] : []),
    ...((extras ?? []) as { etiqueta: string | null }[]).flatMap((e) => (e.etiqueta ? [e.etiqueta] : [])),
  ];
}

/** What this number ordered itself: pieces and status, never amounts. */
export async function pedidosDeNumero(customerId: string, telefono: string): Promise<Pedido[]> {
  const diez = ultimos10(telefono);
  const [ventas, { data: web }] = await Promise.all([
    ventasDe(customerId),
    insforgeAdmin.database
      .from("ordenes_web")
      .select("id, folio, created_at, status, telefono, sale_id, orden_web_items(nombre, qty)")
      .eq("customer_id", customerId)
      .in("status", ["pendiente", "pagada"])
      .order("created_at", { ascending: false })
      .limit(30),
  ]);
  type Web = {
    id: string;
    folio: string;
    created_at: string;
    status: string;
    telefono: string;
    sale_id: string | null;
    orden_web_items: { nombre: string; qty: number }[];
  };
  const enLinea = ((web ?? []) as unknown as Web[]).filter((o) => ultimos10(o.telefono) === diez);
  const yaListadas = new Set(enLinea.map((o) => o.sale_id).filter(Boolean));

  return [
    ...enLinea.map((o) => ({
      id: o.id,
      folio: o.folio,
      fecha: o.created_at,
      piezas: o.orden_web_items.map((i) => `${i.nombre}${i.qty > 1 ? ` ×${i.qty}` : ""}`).join(", "),
      estado: o.status === "pagada" ? "Confirmado" : "En proceso",
    })),
    ...ventas
      .filter((v) => v.pidio_telefono && ultimos10(v.pidio_telefono) === diez && !yaListadas.has(v.id))
      .map((v) => ({ id: v.id, folio: folio(v.id), fecha: v.created_at, piezas: piezas(v), estado: "Mostrador" })),
  ]
    .sort((a, b) => b.fecha.localeCompare(a.fecha))
    .slice(0, 30);
}
