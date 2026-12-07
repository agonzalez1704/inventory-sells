"use server";

import { auth } from "@clerk/nextjs/server";
import { getProfile } from "@/lib/auth/profile";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { attempt, type ActionResult } from "@/lib/errors";
import { MARCA } from "@/lib/marca";
import { SIN_REGLAS, TIPOS_CON_PRECIO, type ReglasPrecio, type TipoConPrecio } from "./reglas";

// Ruli only: Fiable's database doesn't have these tables yet.
const ACTIVO = MARCA.id === "ruli";

export async function cargarReglas(): Promise<ReglasPrecio> {
  if (!ACTIVO) return SIN_REGLAS;
  const [{ data: t }, { data: f }] = await Promise.all([
    insforgeAdmin.database.from("precios_tipo").select("tipo, descuento_pct"),
    insforgeAdmin.database.from("precios_tipo_producto").select("product_id, tipo, price_cents").limit(5000),
  ]);
  const pct: ReglasPrecio["pct"] = {};
  for (const r of (t ?? []) as { tipo: TipoConPrecio; descuento_pct: number }[]) pct[r.tipo] = Number(r.descuento_pct) || 0;
  const fijos: Record<string, number> = {};
  for (const r of (f ?? []) as { product_id: string; tipo: string; price_cents: number }[])
    fijos[`${r.product_id}:${r.tipo}`] = r.price_cents;
  return { pct, fijos };
}

async function requireAdmin(): Promise<void> {
  const { userId } = await auth();
  if (!userId) throw new Error("No autenticado");
  if ((await getProfile(userId))?.role !== "admin") throw new Error("Solo administradores");
  if (!ACTIVO) throw new Error("No disponible");
}

export async function guardarPctTipos(pcts: Partial<Record<TipoConPrecio, number>>): Promise<ActionResult<null>> {
  return attempt("guardarPctTipos", async () => {
    await requireAdmin();
    for (const tipo of TIPOS_CON_PRECIO) {
      const v = pcts[tipo];
      if (v == null) continue;
      if (!(v >= 0 && v <= 100)) throw new Error("El descuento va de 0 a 100%");
      const { error } = await insforgeAdmin.database
        .from("precios_tipo")
        .update({ descuento_pct: Math.round(v * 100) / 100, updated_at: new Date().toISOString() })
        .eq("tipo", tipo);
      if (error) throw new Error(error.message ?? "No se pudo guardar");
    }
    return null;
  });
}

/** Pins a product's price for a type; null clears it (back to the %). */
export async function fijarPrecio(productId: string, tipo: TipoConPrecio, cents: number | null): Promise<ActionResult<null>> {
  return attempt("fijarPrecio", async () => {
    await requireAdmin();
    if (!TIPOS_CON_PRECIO.includes(tipo)) throw new Error("Tipo inválido");
    const db = insforgeAdmin.database.from("precios_tipo_producto");
    const { error } =
      cents == null
        ? await db.delete().eq("product_id", productId).eq("tipo", tipo)
        : cents > 0 && Number.isInteger(cents)
          ? await db.upsert([{ product_id: productId, tipo, price_cents: cents, updated_at: new Date().toISOString() }], { onConflict: "product_id,tipo" })
          : { error: { message: "Precio inválido" } };
    if (error) throw new Error(error.message ?? "No se pudo guardar");
    return null;
  });
}

export type PiezaPrecio = { id: string; sku: string; name: string; price_cents: number };

export async function buscarPiezas(q: string): Promise<PiezaPrecio[]> {
  await requireAdmin();
  const t = q.trim().replace(/[%_,()]/g, " ").trim();
  if (t.length < 2) return [];
  const { data } = await insforgeAdmin.database
    .from("products")
    .select("id, sku, name, price_cents")
    .eq("is_active", true)
    .or(`sku.ilike.%${t}%,name.ilike.%${t}%`)
    .limit(8);
  return (data ?? []) as PiezaPrecio[];
}

/** Products that have a pinned price, for the config table. */
export async function piezasConFijo(ids: string[]): Promise<PiezaPrecio[]> {
  if (!ACTIVO || !ids.length) return [];
  const { data } = await insforgeAdmin.database.from("products").select("id, sku, name, price_cents").in("id", ids);
  return (data ?? []) as PiezaPrecio[];
}
