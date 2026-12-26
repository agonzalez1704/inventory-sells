"use server";

import { assertPermiso, getPermisos } from "@/lib/auth/profile";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { MARCA } from "@/lib/marca";
import { etiquetaCompra, yaRecogida, type SalidaVenta } from "@/modules/compras/estado";

export type OrigenPieza = {
  qty: number;
  nombre: string;
  almacen: string;
  /** The piece's cárdex; null when this person can't open it. */
  cardex: string | null;
  /** Set when the piece was bought to make this sale. */
  compra: { folio: string; proveedor: string; estado: string; href: string | null } | null;
};

/** Ruli: which almacén each piece of a sale left, and the purchase behind it. */
export async function origenDeVenta(saleId: string): Promise<OrigenPieza[]> {
  if (MARCA.id !== "ruli") return [];
  const userId = await assertPermiso("pos_vender");
  const DB = insforgeAdmin.database;
  const [items, compras, perms] = await Promise.all([
    DB.from("sale_items").select("product_id, qty, products(name, inventories(name))").eq("sale_id", saleId),
    DB.from("compras")
      .select(
        "id, folio_pedido, estado, recogida_at, proveedores(nombre), inventories(name), sales(surtida_at, en_camino_at, entregada_at), compra_items(product_id, qty, products(name))",
      )
      .eq("sale_id", saleId)
      .neq("estado", "cancelada")
      .order("created_at", { ascending: true }),
    getPermisos(userId),
  ]);
  const error = items.error ?? compras.error;
  if (error) throw new Error(error.message ?? "No se pudo leer de dónde salió");
  const verCompra = perms.has("admin_total") || perms.has("abastecer");

  const cardexDe = (productId: string) =>
    perms.has("admin_total") || perms.has("inventario_ver") ? `/inventario/${productId}` : null;

  const comprado = new Map<string, number>();
  const filas: OrigenPieza[] = [];
  for (const c of (compras.data ?? []) as unknown as {
    id: string;
    folio_pedido: string | null;
    estado: "recibida" | "borrador";
    recogida_at: string | null;
    proveedores: { nombre: string } | null;
    inventories: { name: string } | null;
    sales: SalidaVenta | null;
    compra_items: { product_id: string; qty: number; products: { name: string } | null }[];
  }[])
    for (const i of c.compra_items) {
      comprado.set(i.product_id, (comprado.get(i.product_id) ?? 0) + Number(i.qty));
      filas.push({
        qty: Number(i.qty),
        nombre: i.products?.name ?? "Pieza",
        almacen: c.inventories?.name ?? "Almacén eliminado",
        cardex: cardexDe(i.product_id),
        compra: {
          folio: c.folio_pedido ?? "Sin folio",
          proveedor: c.proveedores?.nombre ?? "Proveedor",
          estado: etiquetaCompra({ estado: c.estado, venta: { recogida: yaRecogida(c.recogida_at, c.sales) } }).texto,
          href: verCompra ? `/compras/${c.id}` : null,
        },
      });
    }
  // What wasn't bought left the product's own almacén. One product can be on
  // two lines, so purchases are subtracted as they are used up.
  for (const i of (items.data ?? []) as unknown as {
    product_id: string;
    qty: number;
    products: { name: string; inventories: { name: string } | null } | null;
  }[]) {
    const deCompra = Math.min(Number(i.qty), comprado.get(i.product_id) ?? 0);
    comprado.set(i.product_id, (comprado.get(i.product_id) ?? 0) - deCompra);
    if (Number(i.qty) > deCompra)
      filas.push({
        qty: Number(i.qty) - deCompra,
        nombre: i.products?.name ?? "Pieza",
        almacen: i.products?.inventories?.name ?? "Almacén eliminado",
        cardex: cardexDe(i.product_id),
        compra: null,
      });
  }
  return filas;
}
