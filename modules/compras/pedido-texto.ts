// What the supplier reads. No customer, no prices: only what we need from them.
export type PiezaPedida = { qty: number; sku: string | null; nombre: string; marca: string | null };

const linea = (p: PiezaPedida) =>
  [`${p.qty} ×`, p.sku, p.nombre.trim().replace(/\s+/g, " "), p.marca && !p.nombre.toUpperCase().includes(p.marca.toUpperCase()) && `(${p.marca})`]
    .filter(Boolean)
    .join(" ");

export function textoPedido(quien: string, negocio: string, piezas: PiezaPedida[], folio: string): string {
  return [
    `Hola ${quien}, somos ${negocio}. Queremos hacerte este pedido:`,
    ...piezas.map((p) => `• ${linea(p)}`),
    `Referencia: ${folio}`,
    "¿Nos confirmas que lo tienes y para cuándo? Gracias.",
  ].join("\n");
}

/** Template variables can't hold line breaks, and Meta cuts the whole body at
 *  1024 characters. Null: too long to send whole, so it isn't sent at all. */
export function parametrosPedido(quien: string, piezas: PiezaPedida[], folio: string): string[] | null {
  const lista = piezas.map(linea).join("; ");
  return lista.length > 800 ? null : [quien, lista, folio];
}

/** "477 123 4567" → "4771234567"; null when it isn't a Mexican number. */
export function diezDigitos(telefono: string | null | undefined): string | null {
  const d = (telefono ?? "").replace(/\D/g, "");
  return d.length >= 10 && d.length <= 13 ? d.slice(-10) : null;
}
