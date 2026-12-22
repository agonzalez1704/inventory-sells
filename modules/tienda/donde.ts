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

type Tiempo = { almacen?: string | null; entrega_dias?: number | null; entrega_horas?: number | null };

/** When a part gets here, as its inventory was set up. Null = nobody said. */
export function cuandoLlega(v: Tiempo): string | null {
  if (v.almacen === EN_SUCURSAL) return null;
  if (v.entrega_horas) return `Llega en ${v.entrega_horas} ${v.entrega_horas === 1 ? "hora" : "horas"}`;
  const d = v.entrega_dias;
  // Other shops: the days are on top of the shipping, and 0 is plain local stock.
  if (v.almacen !== A_DOMICILIO) return d ? `Llega en +${d} días hábiles` : null;
  if (d == null) return null;
  return d === 0 ? "Llega hoy mismo" : `Llega en ${d} ${d === 1 ? "día hábil" : "días hábiles"}`;
}

/** Same words twice on one part (two warehouses that ship and take the same)
 *  are one choice to the customer: keep the first, and variants arrive cheapest
 *  first. A cheaper one that takes days never hides the one that comes today.
 *  ponytail: only that warehouse's stock counts; split the order across both if
 *  customers start hitting the cap. */
export function unaPorEntrega<V extends Tiempo & { disponible: boolean }>(variantes: V[]): V[] {
  const clave = (v: V) => `${v.almacen}|${cuandoLlega(v) ?? ""}`;
  const conExistencia = new Set(variantes.filter((v) => v.disponible).map((v) => v.almacen));
  const elegida = new Map<string, V>();
  for (const v of variantes) {
    // Sold out there but not elsewhere: not a choice, whatever its time.
    if (!v.almacen || (!v.disponible && conExistencia.has(v.almacen))) continue;
    if (!elegida.has(clave(v))) elegida.set(clave(v), v);
  }
  return variantes.filter((v) => !v.almacen || elegida.get(clave(v)) === v);
}

/** Pickup leads; then whatever arrives sooner. */
export const sucursalPrimero = (a: Tiempo, b: Tiempo): number =>
  Number(b.almacen === EN_SUCURSAL) - Number(a.almacen === EN_SUCURSAL) || horas(a) - horas(b);

const horas = (v: Tiempo) => v.entrega_horas ?? (v.entrega_dias ?? 0) * 24;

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
