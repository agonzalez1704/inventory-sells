"use server";

import { after } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { createInsForgeServerClient } from "@/lib/insforge/server";
import { assertPermiso } from "@/lib/auth/profile";
import { attempt, type ActionResult } from "@/lib/errors";
import { notifySurtida, notifySurtidoNuevo } from "@/lib/push";

// Ruli only: the columns behind this file exist only in Ruli's database.

export type NotaPorSurtir = {
  id: string;
  /** A credit note, or a sale paid on the spot that leaves a domicilio. */
  tipo: "nota" | "venta";
  cliente: string;
  pidio: string | null;
  vendedor: string | null;
  soldBy: string | null;
  entrega: "presencial" | "domicilio" | null;
  direccion: string | null;
  recibe: string | null;
  ruta: "ruta" | "expres" | null;
  estado: "por_tomar" | "surtiendo";
  desde: string;
  surtidorId: string | null;
  surtidor: string | null;
  tomadoAt: string | null;
  piezas: { nombre: string; sku: string | null; qty: number; donde: string | null }[];
};

type Fila = {
  id: string;
  status: string;
  customer_name: string | null;
  pidio_nombre: string | null;
  sold_by: string | null;
  entrega: NotaPorSurtir["entrega"];
  entrega_direccion: string | null;
  entrega_recibe: string | null;
  entrega_ruta: NotaPorSurtir["ruta"];
  surtido_estado: NotaPorSurtir["estado"];
  surtido_desde: string;
  surtidor_id: string | null;
  surtido_tomado_at: string | null;
  sale_items: { qty: number; products: { name: string; sku: string | null; inventories: { name: string } | null } | null }[];
};

/** What waits for a surtidor, and what one is picking now. Oldest first. */
export async function notasPorSurtir(): Promise<NotaPorSurtir[]> {
  await assertPermiso("surtir");
  const { data } = await insforgeAdmin.database
    .from("sales")
    .select(
      "id, status, customer_name, pidio_nombre, sold_by, entrega, entrega_direccion, entrega_recibe, entrega_ruta, surtido_estado, surtido_desde, surtidor_id, surtido_tomado_at, sale_items(qty, products(name, sku, inventories(name)))",
    )
    .in("surtido_estado", ["por_tomar", "surtiendo"])
    .neq("status", "void")
    .order("surtido_desde", { ascending: true })
    .limit(100);
  const filas = (data ?? []) as unknown as Fila[];
  const ids = [...new Set(filas.flatMap((f) => [f.sold_by, f.surtidor_id]).filter(Boolean))] as string[];
  const { data: profs } = ids.length
    ? await insforgeAdmin.database.from("profiles").select("id, full_name").in("id", ids)
    : { data: [] };
  const nombre = new Map(((profs ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name]));
  return filas.map((f) => ({
    id: f.id,
    tipo: f.status === "pending" ? "nota" : "venta",
    cliente: f.customer_name ?? "Mostrador",
    pidio: f.pidio_nombre,
    vendedor: (f.sold_by && nombre.get(f.sold_by)) || null,
    soldBy: f.sold_by,
    entrega: f.entrega,
    direccion: f.entrega_direccion,
    recibe: f.entrega_recibe,
    ruta: f.entrega_ruta,
    estado: f.surtido_estado,
    desde: f.surtido_desde,
    surtidorId: f.surtidor_id,
    surtidor: (f.surtidor_id && nombre.get(f.surtidor_id)) || null,
    tomadoAt: f.surtido_tomado_at,
    piezas: (f.sale_items ?? []).map((i) => ({
      nombre: i.products?.name ?? "Pieza",
      sku: i.products?.sku ?? null,
      qty: Number(i.qty),
      donde: i.products?.inventories?.name ?? null,
    })),
  }));
}

/** The RPCs check who may do what; the user's own token says who is asking. */
async function rpc(fn: string, saleId: string) {
  const { userId } = await auth();
  if (!userId) throw new Error("No autenticado");
  const insforge = await createInsForgeServerClient();
  const { data, error } = await insforge.database.rpc(fn, { p_sale_id: saleId });
  if (error) throw new Error(error.message ?? "No se pudo");
  revalidatePath("/surtido");
  revalidatePath("/fiados");
  revalidatePath("/ventas");
  return { userId, data };
}

export async function tomarNota(saleId: string): Promise<ActionResult> {
  return attempt("tomarNota", async () => {
    await rpc("surtido_tomar", saleId);
    return null;
  });
}

export async function soltarNota(saleId: string): Promise<ActionResult> {
  return attempt("soltarNota", async () => {
    const { userId } = await rpc("surtido_soltar", saleId);
    after(() => notifySurtidoNuevo(saleId, userId));
    return null;
  });
}

/** By the surtidor or the seller: either way it goes back to the seller. */
export async function marcarSurtida(saleId: string): Promise<ActionResult> {
  return attempt("marcarSurtida", async () => {
    const { userId } = await rpc("surtido_marcar", saleId);
    after(() => notifySurtida(saleId, userId));
    return null;
  });
}

/** An online credit order: the first seller to take it owns it. */
export async function tomarNotaOnline(saleId: string): Promise<ActionResult> {
  return attempt("tomarNotaOnline", async () => {
    await rpc("nota_online_tomar", saleId);
    return null;
  });
}

export async function mandarASurtir(saleId: string): Promise<ActionResult> {
  return attempt("mandarASurtir", async () => {
    const { userId } = await rpc("surtido_mandar", saleId);
    after(() => notifySurtidoNuevo(saleId, userId));
    return null;
  });
}
