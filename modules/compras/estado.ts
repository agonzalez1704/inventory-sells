/** How sales are named everywhere: the first 8 of the id ("7848C438"). */
export const folioVenta = (id: string) => id.slice(0, 8).toUpperCase();

export type SalidaVenta = { surtida_at: string | null; en_camino_at: string | null; entregada_at: string | null };

/** Someone marked it, or its sale already moved on with the pieces in hand. */
export const yaRecogida = (recogidaAt: string | null | undefined, s: SalidaVenta | null | undefined) =>
  !!(recogidaAt || s?.surtida_at || s?.en_camino_at || s?.entregada_at);

/** A purchase born from a sale is booked as "recibida" at the till; what
 *  people need to know is whether the pieces were fetched. */
export function etiquetaCompra(c: {
  estado: "borrador" | "recibida" | "cancelada";
  venta?: { recogida: boolean } | null;
}): { texto: string; tono: "neutral" | "accent" | "warning" | "success" } {
  if (c.estado === "cancelada") return { texto: "Cancelada", tono: "neutral" };
  if (c.estado === "borrador") return { texto: "Borrador", tono: "warning" };
  if (!c.venta) return { texto: "Recibida", tono: "accent" };
  return c.venta.recogida ? { texto: "Recogida", tono: "success" } : { texto: "Por recoger", tono: "warning" };
}
