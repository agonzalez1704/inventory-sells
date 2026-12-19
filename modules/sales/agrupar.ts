// One part number, one card: the same SKU stocked in Mostrador and in
// Guadalajara is one piece in two places. Rows come back best-first.
type Fila = { id: string; sku: string; quantity: number; inventory_id?: string; brand?: string | null };

export function agruparPorSku<T extends Fila>(
  ps: T[],
  vendible: (p: T) => boolean,
  orden: (inventoryId: string) => number,
): T[][] {
  const grupos = new Map<string, T[]>();
  for (const p of ps) {
    const k = p.sku.trim().toUpperCase();
    grupos.set(k, [...(grupos.get(k) ?? []), p]);
  }
  // Sellable stock first, then stock elsewhere, then empty; oldest almacén breaks ties.
  const rango = (p: T) => (vendible(p) && p.quantity > 0 ? 0 : p.quantity > 0 ? 1 : 2) * 1e4 + orden(p.inventory_id ?? "");
  return [...grupos.values()].flatMap(porMarca).map((filas) => [...filas].sort((a, b) => rango(a) - rango(b)));
}

/** GROB 1032 and EAGLE 1032 are different parts at different prices: one card
 *  each. A row with no brand stays with the others unless there are several. */
function porMarca<T extends Fila>(filas: T[]): T[][] {
  if (marcasDe(filas).length < 2) return [filas];
  const grupos = new Map<string, T[]>();
  for (const f of filas) {
    const m = marcasDe([f])[0] ?? "";
    grupos.set(m, [...(grupos.get(m) ?? []), f]);
  }
  return [...grupos.values()];
}

/** The row the card's + adds to: the first sellable one with room left. */
export function siguienteFila<T extends Fila>(filas: T[], cart: Record<string, number>, vendible: (p: T) => boolean): T {
  return filas.find((f) => vendible(f) && (cart[f.id] ?? 0) < f.quantity) ?? filas[0];
}

/** Where the pieces sit, for the card. One almacén: its name. Several with
 *  stock: each with its own count, ["Mostrador 6", "Guadalajara 100"]. None
 *  with stock: the card's own row. */
export function almacenesDe(filas: { quantity: number; inventory_name?: string | null }[]): string[] {
  const nombre = (f: { inventory_name?: string | null }) =>
    (f.inventory_name ?? "").toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
  const con = filas.filter((f) => f.quantity > 0 && f.inventory_name);
  if (con.length > 1) return con.map((f) => `${nombre(f)} ${f.quantity}`);
  const f = con[0] ?? filas[0];
  return f?.inventory_name ? [nombre(f)] : [];
}

/** The same part sold at two prices (1 from Mostrador, 2 bought at Guadalajara's)
 *  is two lines but one piece to return: total pieces at their average price,
 *  the same sum devolver_items does. */
export function juntarLineas<T extends { product_id: string | null; qty: number; unit_price_cents: number }>(items: T[]): T[] {
  const m = new Map<string | null, T>();
  for (const it of items) {
    const ya = m.get(it.product_id);
    if (!ya) m.set(it.product_id, it);
    else {
      const qty = ya.qty + it.qty;
      m.set(it.product_id, { ...ya, qty, unit_price_cents: (ya.qty * ya.unit_price_cents + it.qty * it.unit_price_cents) / qty });
    }
  }
  return [...m.values()].map((l) => ({ ...l, unit_price_cents: Math.round(l.unit_price_cents) }));
}

/** Brands that share this part number: more than one is different parts. */
export function marcasDe(filas: { brand?: string | null }[]): string[] {
  return [...new Set(filas.map((f) => (f.brand ?? "").trim().toUpperCase()).filter(Boolean))];
}
