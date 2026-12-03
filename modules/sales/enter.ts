import { filasDeSku, buscarProductos } from "@/modules/inventory/buscar";
import { normalize } from "@/lib/search";
import { marcasDe } from "./agrupar";
import type { SalesProduct } from "./SalesScreen";

const compacta = (s: string) => normalize(s).replace(/ /g, "");

/**
 * What Enter adds, in the POS and in quotes: every almacén's row of one part.
 * The exact part number, or else the top search hit (in stock first). Looked up
 * fresh, because a scanner is faster than the debounce.
 *
 * The caller picks the almacén (counter first). `marcas` comes back instead of
 * rows when the number belongs to several brands: those are different parts at
 * different prices, so a person has to choose.
 */
export async function piezaDeTexto(
  texto: string,
): Promise<{ filas: SalesProduct[]; marcas?: undefined } | { filas?: undefined; marcas: string[] } | null> {
  const t = texto.trim();
  let filas = (await filasDeSku(t.toUpperCase())) as SalesProduct[];
  if (!filas.length) {
    const rows = (await buscarProductos({ query: t, limit: 5 })) as SalesProduct[];
    const exacta = rows.find((r) => compacta(r.sku) === compacta(t));
    const p = exacta ?? rows.find((r) => r.quantity > 0) ?? rows[0];
    if (!p) return null;
    filas = (await filasDeSku(p.sku)) as SalesProduct[];
    // A search hit already names its brand; only a bare number is ambiguous.
    if (!exacta) {
      const marca = marcasDe([p])[0];
      filas = filas.filter((f) => marcasDe([f])[0] === marca);
    }
    if (!filas.length) filas = [p];
  }
  const marcas = marcasDe(filas);
  return marcas.length > 1 ? { marcas } : { filas };
}
