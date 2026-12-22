"use server";

import { insforgeAdmin } from "@/lib/insforge/admin";
import { cotizarEnvio, paqueteParaPiezas, type Tarifa } from "@/lib/skydropx";
import { buscarCP, type LugarCP } from "@/lib/cp-mexico";
import { attempt, type ActionResult } from "@/lib/errors";
import { idMostrador } from "./lecturas";
import { MOTIVO_TRAER, cuandoLlega, entregaDe, hayQueTraer } from "./donde";

// Public checkout. Everything the browser sends is untrusted: prices and
// availability are re-read from the catalog here, and again (under a row lock)
// inside crear_orden_web.

export type CartLinea = { id: string; qty: number };

export type LineaValidada = {
  id: string;
  nombre: string;
  precio_cents: number;
  imagen: string | null;
  qty: number;
  /** Extra business days because this line's stock sits in another city. */
  entrega_dias: number;
  /** What its warehouse promises (cuandoLlega). Null = nobody said. */
  llega: string | null;
  /** The supplier ships this line straight to the customer. */
  es_dropship: boolean;
  /** Ruli: picked up at the counter or brought from another warehouse
   *  (donde.ts). Null in the other shops. */
  almacen: string | null;
};

export type Resumen = {
  lineas: LineaValidada[];
  subtotal_cents: number;
  /** Dropped because they went out of stock / inactive while browsing. */
  removidos: string[];
  /** The PHYSICAL shipment's extra business days: the slowest warehouse wins. */
  demora_dias: number;
  /** Pieces that ship from us — what the Skydropx parcel actually weighs. */
  piezas_fisicas: number;
  /** Slowest dropship line's business days. 0 = no dropship lines. */
  demora_dropship: number;
};

type Row = {
  id: string;
  name: string;
  price_cents: number;
  quantity: number;
  image_url: string | null;
  is_active: boolean;
  inventory_id: string;
  inventories: { entrega_dias_habiles: number | null; entrega_horas: number | null; es_dropship: boolean | null; solo_consulta: boolean | null } | null;
};

// Re-price the cart from the catalog. Never trust client prices.
export async function validarCarrito(
  lineas: CartLinea[],
): Promise<ActionResult<Resumen>> {
  return attempt("validarCarrito", async () => {
    const ids = [...new Set(lineas.map((l) => l.id))].filter(Boolean);
    if (ids.length === 0) throw new Error("Tu carrito está vacío");

    const [{ data }, mostrador] = await Promise.all([
      insforgeAdmin.database
        .from("products")
        .select("id, name, price_cents, quantity, image_url, is_active, inventory_id, inventories(entrega_dias_habiles, entrega_horas, es_dropship, solo_consulta)")
        .in("id", ids),
      idMostrador(),
    ]);
    const rows = (data ?? []) as unknown as Row[];
    const byId = new Map(rows.map((r) => [r.id, r]));

    const out: LineaValidada[] = [];
    const removidos: string[] = [];
    for (const l of lineas) {
      const p = byId.get(l.id);
      const qty = Math.max(1, Math.floor(l.qty));
      const dropship = p?.inventories?.es_dropship ?? false;
      // Must be active and priced; stock only gates lines WE hold — a dropship
      // line's stock is the supplier's problem, not a reason to drop it.
      if (!p || !p.is_active || p.inventories?.solo_consulta || p.price_cents <= 0 || (!dropship && p.quantity <= 0)) {
        if (p) removidos.push(p.name);
        continue;
      }
      const almacen = entregaDe(p.inventory_id, mostrador);
      out.push({
        id: p.id,
        nombre: p.name,
        precio_cents: p.price_cents,
        imagen: p.image_url,
        // Silently cap at what's really available — never reveal the number.
        qty: dropship ? qty : Math.min(qty, p.quantity),
        entrega_dias: p.inventories?.entrega_dias_habiles ?? 0,
        es_dropship: dropship,
        llega: cuandoLlega({
          almacen,
          entrega_dias: p.inventories?.entrega_dias_habiles,
          entrega_horas: p.inventories?.entrega_horas,
        }),
        almacen,
      });
    }
    if (out.length === 0)
      throw new Error("Los productos de tu carrito ya no están disponibles");

    const fisicas = out.filter((l) => !l.es_dropship);
    const drop = out.filter((l) => l.es_dropship);
    return {
      lineas: out,
      subtotal_cents: out.reduce((s, l) => s + l.precio_cents * l.qty, 0),
      removidos,
      // Two shipments, two promises. The physical parcel is paced by its
      // slowest warehouse; the dropship block travels on its own from the
      // supplier and must never drag the local parcel's date with it.
      demora_dias: Math.max(0, ...fisicas.map((l) => l.entrega_dias)),
      piezas_fisicas: fisicas.reduce((s, l) => s + l.qty, 0),
      demora_dropship: Math.max(0, ...drop.map((l) => l.entrega_dias)),
    };
  });
}

export type OpcionEnvio = Tarifa;

export async function cotizarParaCP(
  cp: string,
  estado: string,
  municipio: string,
  piezas: number,
): Promise<ActionResult<OpcionEnvio[]>> {
  return attempt("cotizarParaCP", async () => {
    if (!/^\d{5}$/.test(cp)) throw new Error("Código postal inválido (5 dígitos)");
    if (!estado.trim() || !municipio.trim())
      throw new Error("Falta estado o municipio");

    const rates = await cotizarEnvio(
      { cp, estado: estado.trim(), municipio: municipio.trim() },
      paqueteParaPiezas(piezas),
    );
    if (rates.length === 0)
      throw new Error(
        "No encontramos paqueterías para ese código postal. Escríbenos por WhatsApp.",
      );
    // Only the cheapest few — a 13-option list is a decision, not a service.
    return rates.slice(0, 4);
  });
}


/**
 * What a postal code implies, so the customer does not retype it.
 *
 * Public on purpose — the storefront has no session, and a postal code is not
 * anybody's secret.
 */
export async function lugarDeCP(cp: string): Promise<LugarCP | null> {
  return buscarCP(cp);
}

export type PreviewApartado = {
  /** Hours the shop would hold this cart. Null when it cannot be held. */
  horas: number | null;
  /** Why not, in the customer's words. */
  motivo: string | null;
};

/**
 * How long this cart would be held, before anything is reserved — so the
 * button can say "Apartar por 2 horas" instead of promising a vague hold.
 * Same function the hold itself uses (horas_apartado), so the promise and the
 * reservation cannot disagree.
 */
export async function previewApartado(
  lineas: CartLinea[],
): Promise<ActionResult<PreviewApartado>> {
  return attempt("previewApartado", async () => {
    const val = await validarCarrito(lineas);
    if (!val.ok) throw new Error(val.error);
    if (val.data.lineas.some((l) => l.es_dropship))
      return {
        horas: null,
        motivo: "Hay piezas que pedimos al proveedor: esas se pagan en línea para poder pedirlas.",
      };
    if (hayQueTraer(val.data.lineas)) return { horas: null, motivo: MOTIVO_TRAER };
    const { data, error } = await insforgeAdmin.database.rpc("horas_apartado", {
      p_items: val.data.lineas.map((l) => ({ product_id: l.id, qty: l.qty })),
    });
    if (error) throw new Error(error.message ?? "No se pudo calcular el apartado");
    return { horas: Number(data), motivo: null };
  });
}
