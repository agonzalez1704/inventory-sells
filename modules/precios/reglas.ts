// Prices by customer type — the same rule the database applies in
// precio_unitario / descuento_de_venta, so screens show what the sale charges:
// a customer's own % wins; otherwise their type's pinned price for the
// product, else their type's %. "publico" pays the list price.

export const TIPOS_CON_PRECIO = ["mayoreo", "tecnico", "taller"] as const;
export type TipoConPrecio = (typeof TIPOS_CON_PRECIO)[number];

export const NOMBRE_TIPO: Record<string, string> = {
  publico: "Público",
  mayoreo: "Mayoreo",
  tecnico: "Técnico",
  taller: "Taller",
};

export type ReglasPrecio = {
  /** % off the list price per type. */
  pct: Partial<Record<TipoConPrecio, number>>;
  /** Pinned prices, keyed `${productId}:${tipo}`. */
  fijos: Record<string, number>;
};
export const SIN_REGLAS: ReglasPrecio = { pct: {}, fijos: {} };

export type ClientePrecio = { tipo?: string | null; descuento_pct?: number | null; is_system?: boolean } | null;

const conPct = (lista: number, pct: number) => Math.round((lista * (100 - pct)) / 100);

/** What a line charges when the till typed a price for it: never below the
 *  normal one (same rule as precio_en_ticket in the database). */
export function precioEnTicket(normal: number, lista: number, subido?: number | null): number {
  return subido && subido > Math.max(lista, normal) ? subido : normal;
}

export function precioCliente(lista: number, productId: string, c: ClientePrecio, r: ReglasPrecio): number {
  if (!c || c.is_system) return lista;
  const propio = Number(c.descuento_pct) || 0;
  if (propio > 0) return conPct(lista, propio);
  const tipo = c.tipo as TipoConPrecio;
  if (!TIPOS_CON_PRECIO.includes(tipo)) return lista;
  return r.fijos[`${productId}:${tipo}`] ?? conPct(lista, r.pct[tipo] ?? 0);
}
