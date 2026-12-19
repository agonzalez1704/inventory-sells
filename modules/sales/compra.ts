"use server";

import { assertPermiso } from "@/lib/auth/profile";
import { attempt, type ActionResult } from "@/lib/errors";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { MARCA } from "@/lib/marca";
import { diezDigitos } from "@/modules/compras/pedido-texto";
import { enviarPedidos, type PedidoProveedor } from "@/modules/compras/pedido";

/** Ruli: what isn't in Mostrador is bought as it is sold (venta-con-compra). */

export type ProveedorPos = { id: string; nombre: string; telefono: string | null };

export async function proveedoresParaCompra(): Promise<{
  proveedores: ProveedorPos[];
  /** inventory_id -> who it was bought from last time. */
  ultimos: Record<string, string>;
}> {
  await assertPermiso("pos_vender");
  if (MARCA.id !== "ruli") return { proveedores: [], ultimos: {} };
  const [{ data: provs, error }, { data: compras }] = await Promise.all([
    insforgeAdmin.database.from("proveedores").select("id, nombre, telefono").eq("is_active", true).order("nombre"),
    insforgeAdmin.database
      .from("compras")
      .select("proveedor_id, origen_inventory_id")
      .not("origen_inventory_id", "is", null)
      .neq("estado", "cancelada")
      .order("created_at", { ascending: false })
      .limit(300),
  ]);
  if (error) throw new Error(error.message ?? "No se pudieron leer los proveedores");
  const proveedores = ((provs ?? []) as ProveedorPos[]).map((p) => ({ ...p, telefono: diezDigitos(p.telefono) }));
  const ultimos: Record<string, string> = {};
  for (const c of (compras ?? []) as { proveedor_id: string; origen_inventory_id: string }[])
    if (!ultimos[c.origen_inventory_id] && proveedores.some((p) => p.id === c.proveedor_id && p.telefono))
      ultimos[c.origen_inventory_id] = c.proveedor_id;
  return { proveedores, ultimos };
}

/** A new supplier, or the missing WhatsApp of one we already have. */
export async function guardarProveedor(nombre: string, telefono: string): Promise<ActionResult<ProveedorPos>> {
  return attempt("guardarProveedor", async () => {
    const userId = await assertPermiso("pos_vender");
    const n = nombre.trim().replace(/\s+/g, " ");
    const tel = diezDigitos(telefono);
    if (n.length < 2) throw new Error("Escribe el nombre del proveedor");
    if (!tel) throw new Error("Escribe el WhatsApp a 10 dígitos");
    const DB = insforgeAdmin.database;
    const { data: todos } = await DB.from("proveedores").select("id, nombre, telefono, is_active");
    const ya = ((todos ?? []) as (ProveedorPos & { is_active: boolean })[]).find(
      (p) => p.nombre.trim().toLowerCase() === n.toLowerCase(),
    );
    if (ya) {
      if (!ya.is_active) throw new Error(`${ya.nombre} está dado de baja. Reactívalo en Proveedores.`);
      const suyo = diezDigitos(ya.telefono);
      // Changing a number somebody already registered is not the seller's call.
      if (suyo && suyo !== tel) throw new Error(`${ya.nombre} ya está registrado con otro WhatsApp`);
      if (!suyo) {
        const { error } = await DB.from("proveedores").update({ telefono: tel }).eq("id", ya.id);
        if (error) throw new Error(error.message ?? "No se guardó el WhatsApp");
      }
      return { id: ya.id, nombre: ya.nombre, telefono: tel };
    }
    const { data, error } = await DB.from("proveedores")
      .insert([{ nombre: n, telefono: tel, lead_time_dias: 0, created_by: userId }])
      .select("id, nombre, telefono")
      .single();
    if (error || !data) throw new Error(error?.message ?? "No se pudo guardar");
    return data as ProveedorPos;
  });
}

/** Order this sale's pieces by WhatsApp. Again for "Reintentar": what already went out stays. */
export async function mandarPedidosDeVenta(saleId: string): Promise<ActionResult<PedidoProveedor[]>> {
  return attempt("mandarPedidosDeVenta", async () => {
    const userId = await assertPermiso("pos_vender");
    if (MARCA.id !== "ruli") return [];
    return enviarPedidos({ saleId }, userId);
  });
}
