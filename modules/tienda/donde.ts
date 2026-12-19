// Ruli: the customer never reads a warehouse name. Whatever sits at the counter
// (Mostrador) is "Recoger en sucursal"; everything else (CEDIS, Guadalajara…)
// is "A domicilio". Those two words travel as `almacen` on a variant, a cart
// line and a validated line; other shops keep their inventory names there.

export const EN_SUCURSAL = "Recoger en sucursal";
export const A_DOMICILIO = "A domicilio";

/** The words for a part's inventory. `mostrador` is the counter's id: the
 *  oldest inventory, same rule as inventario_mostrador() in SQL. */
export function entregaDe(inventoryId: string | null | undefined, mostrador: string | null): string | null {
  if (!inventoryId || !mostrador) return null;
  return inventoryId === mostrador ? EN_SUCURSAL : A_DOMICILIO;
}

/** Same words twice on one part (two warehouses that ship) are one choice to
 *  the customer: keep the first, and variants arrive cheapest first.
 *  ponytail: only that warehouse's stock counts; split the order across both if
 *  customers start hitting the cap. */
export function unaPorEntrega<V extends { almacen?: string | null; disponible: boolean }>(variantes: V[]): V[] {
  const elegida = new Map<string, V>();
  for (const v of variantes) {
    if (!v.almacen) continue;
    const antes = elegida.get(v.almacen);
    if (!antes || (!antes.disponible && v.disponible)) elegida.set(v.almacen, v);
  }
  return variantes.filter((v) => !v.almacen || elegida.get(v.almacen) === v);
}

/** Pickup leads; then whatever arrives sooner. */
export const sucursalPrimero = (
  a: { almacen?: string | null; entrega_dias?: number | null },
  b: { almacen?: string | null; entrega_dias?: number | null },
): number =>
  Number(b.almacen === EN_SUCURSAL) - Number(a.almacen === EN_SUCURSAL) || (a.entrega_dias ?? 0) - (b.entrega_dias ?? 0);

/** Anything that has to travel to the counter before it can be picked up. */
export const hayQueTraer = (lineas: { almacen?: string | null }[]): boolean =>
  lineas.some((l) => l.almacen === A_DOMICILIO);

/** Why that cart cannot be held without paying: the hold lasts hours, less than
 *  the part takes to arrive. */
export const MOTIVO_TRAER = "Para traer piezas a sucursal, el pedido se paga en línea o va a tu crédito.";

/** What a cart line says once the customer chose how to receive the order. */
export function comoLlega(almacen: string | null | undefined, tipo: "envio" | "recoger"): string | null {
  if (almacen !== EN_SUCURSAL && almacen !== A_DOMICILIO) return almacen ?? null;
  if (tipo === "envio") return A_DOMICILIO;
  return almacen === EN_SUCURSAL ? "Recoger hoy en sucursal" : "Recoger cuando llegue a sucursal";
}

/** Carts saved before this change carry the warehouse's name. */
export function sinNombreDeAlmacen(almacen: string | null | undefined): string | null {
  if (!almacen || almacen === EN_SUCURSAL || almacen === A_DOMICILIO) return almacen ?? null;
  return /^mostrador$/i.test(almacen.trim()) ? EN_SUCURSAL : A_DOMICILIO;
}
