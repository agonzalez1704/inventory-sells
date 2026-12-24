// Our cost against the supplier's ticket. Pure, for scripts/check-costo-ticket.ts.
const IVA = 0.16;
const TOLERANCIA_PCT = 1;

/** Our costs include IVA, so the ticket's price is brought to the same base. */
export function costoConIva(pesos: number, ivaAparte: boolean): number {
  return Math.round(pesos * 100 * (ivaAparte ? 1 + IVA : 1));
}

export const coincide = (nuestro: number, proveedor: number) =>
  Math.abs(proveedor - nuestro) * 100 <= nuestro * TOLERANCIA_PCT;

/** 8.04 → "+8%", -1.24 → "-1.2%" */
export function diferenciaPct(nuestro: number, proveedor: number): string {
  const pct = Math.round(((proveedor - nuestro) / nuestro) * 1000) / 10;
  return `${pct > 0 ? "+" : ""}${pct}%`;
}

type Linea = { costo_unitario_cents: number; costo_proveedor_cents?: number | null };

export const noCoincide = (i: Linea) =>
  Number(i.costo_unitario_cents) > 0 &&
  !!i.costo_proveedor_cents &&
  !coincide(Number(i.costo_unitario_cents), Number(i.costo_proveedor_cents));

/** null: no ticket yet. "revisar": a ticket came, but some piece could not be compared. */
export function estadoTicket(ticketAt: string | null | undefined, items: Linea[]): "coincide" | "no_coincide" | "revisar" | null {
  if (!ticketAt) return null;
  if (items.some(noCoincide)) return "no_coincide";
  return items.length && items.every((i) => Number(i.costo_unitario_cents) > 0 && i.costo_proveedor_cents) ? "coincide" : "revisar";
}
