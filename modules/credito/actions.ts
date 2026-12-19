"use server";

// Credit authorizations (Ruli): a seller's note over the customer's limit waits
// for a dueño or encargado; every debt movement lands in credito_movimientos.
// The rules live in the database (migration autorizacion-credito); these are
// thin wrappers plus the push notifications.

import { after } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { createInsForgeServerClient } from "@/lib/insforge/server";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { attempt, type ActionResult } from "@/lib/errors";
import { pushToUsers } from "@/lib/push";
import { getProfile } from "@/lib/auth/profile";
import { formatMXN } from "@/lib/money";

async function cliente() {
  const { userId } = await auth();
  if (!userId) throw new Error("No autenticado");
  return { userId, db: (await createInsForgeServerClient()).database };
}

async function nombreCliente(customerId: string): Promise<string> {
  const { data } = await insforgeAdmin.database
    .from("customers").select("numero, nombre").eq("id", customerId).maybeSingle();
  const c = data as { numero: number | null; nombre: string } | null;
  return c ? `${c.numero != null ? `#${c.numero} ` : ""}${c.nombre}` : "Cliente";
}

/** The seller asks. Null when the note isn't blocked after all. */
export async function solicitarAutorizacion(
  customerId: string,
  items: { product_id: string; qty: number; precio_cents?: number }[],
  descuentoPct: number | null,
): Promise<ActionResult<{ id: string | null }>> {
  return attempt("solicitarAutorizacion", async () => {
    const { userId, db } = await cliente();
    const { data, error } = await db.rpc("solicitar_autorizacion_credito", {
      p_customer_id: customerId,
      p_items: items,
      ...(descuentoPct != null ? { p_descuento_pct: descuentoPct } : {}),
    });
    if (error) throw new Error(error.message ?? "No se pudo pedir la autorización");
    const id = (data as string | null) ?? null;
    if (id) {
      after(async () => {
        const [{ data: a }, { data: users }, quien, nombre] = await Promise.all([
          insforgeAdmin.database.from("autorizaciones_credito").select("monto_cents, motivo").eq("id", id).maybeSingle(),
          insforgeAdmin.database.rpc("usuarios_con_permiso", { p_permiso: "credito_autorizar" }),
          getProfile(userId),
          nombreCliente(customerId),
        ]);
        const aut = a as { monto_cents: number; motivo: string | null } | null;
        await pushToUsers(
          ((users ?? []) as { user_id: string }[]).map((u) => u.user_id).filter((u) => u !== userId),
          {
            title: `Autorizar crédito: ${nombre}`,
            body: `${quien?.full_name || "Caja"} quiere fiar ${formatMXN(aut?.monto_cents ?? 0)}. ${aut?.motivo ?? ""}`.slice(0, 180),
            url: "/inicio",
            tag: `aut-${id}`,
          },
        );
      });
    }
    return { id };
  });
}

export async function cancelarAutorizacion(id: string): Promise<ActionResult> {
  return attempt("cancelarAutorizacion", async () => {
    const { db } = await cliente();
    const { error } = await db.rpc("cancelar_autorizacion_credito", { p_id: id });
    if (error) throw new Error(error.message ?? "No se pudo cancelar");
    return null;
  });
}

/** Dueño or encargado decides; the seller gets a push (and sees it live at the till). */
export async function resolverAutorizacion(id: string, aceptar: boolean): Promise<ActionResult> {
  return attempt("resolverAutorizacion", async () => {
    const { userId, db } = await cliente();
    const { data, error } = await db.rpc("resolver_autorizacion_credito", { p_id: id, p_aceptar: aceptar });
    if (error) throw new Error(error.message ?? "No se pudo resolver");
    const vendedor = String(data);
    after(async () => {
      const [{ data: a }, quien] = await Promise.all([
        insforgeAdmin.database.from("autorizaciones_credito").select("customer_id, monto_cents").eq("id", id).maybeSingle(),
        getProfile(userId),
      ]);
      const aut = a as { customer_id: string; monto_cents: number } | null;
      const nombre = aut ? await nombreCliente(aut.customer_id) : "Cliente";
      await pushToUsers([vendedor], {
        title: aceptar ? `Crédito autorizado: ${nombre}` : `Crédito rechazado: ${nombre}`,
        body: `${quien?.full_name || "El encargado"} ${aceptar ? "autorizó" : "rechazó"} la nota de ${formatMXN(aut?.monto_cents ?? 0)}.`,
        url: "/pos",
        tag: `aut-${id}`,
      });
    });
    return null;
  });
}

export type MovimientoCredito = {
  created_at: string;
  tipo: string;
  monto_antes: number | null;
  monto_despues: number | null;
  detalle: string | null;
  quien: string;
  sale_id: string | null;
};

export async function historialCredito(customerId: string): Promise<ActionResult<MovimientoCredito[]>> {
  return attempt("historialCredito", async () => {
    const { db } = await cliente();
    const { data, error } = await db.rpc("historial_credito", { p_customer_id: customerId });
    if (error) throw new Error(error.message ?? "No se pudo leer el historial");
    return ((data ?? []) as MovimientoCredito[]).map((m) => ({
      ...m,
      monto_antes: m.monto_antes != null ? Number(m.monto_antes) : null,
      monto_despues: m.monto_despues != null ? Number(m.monto_despues) : null,
    }));
  });
}

export type SaldoInicialActual = {
  id: string;
  monto_cents: number;
  pagado_cents: number;
  fecha: string;
  vence: string | null;
  nota: string | null;
};

/** The customer's open saldo inicial, to edit it. */
export async function saldoInicialDe(customerId: string): Promise<ActionResult<SaldoInicialActual | null>> {
  return attempt("saldoInicialDe", async () => {
    const { db } = await cliente();
    const { data, error } = await db
      .from("sales")
      .select("id, total_cents, created_at, vence, note, sale_pagos(monto_cents)")
      .eq("customer_id", customerId)
      .eq("saldo_inicial", true)
      .eq("status", "pending")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message ?? "No se pudo leer la deuda de inicio");
    const s = data as {
      id: string; total_cents: number; created_at: string; vence: string | null; note: string | null;
      sale_pagos: { monto_cents: number }[] | null;
    } | null;
    if (!s) return null;
    // The note is "Saldo inicial · vence dd/mm/aaaa · <nota>": keep only the free text.
    const nota = (s.note ?? "").split(" · ").filter((p, i) => i > 0 && !p.startsWith("vence ")).join(" · ");
    return {
      id: s.id,
      monto_cents: s.total_cents,
      pagado_cents: (s.sale_pagos ?? []).reduce((t, p) => t + p.monto_cents, 0),
      fecha: new Date(s.created_at).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" }),
      vence: s.vence,
      nota: nota || null,
    };
  });
}

export async function guardarSaldoInicial(
  customerId: string,
  saleId: string | null,
  saldo: { monto_cents: number; fecha: string; vence: string | null; nota: string | null },
): Promise<ActionResult> {
  return attempt("guardarSaldoInicial", async () => {
    const { db } = await cliente();
    const args = { p_monto_cents: saldo.monto_cents, p_fecha: saldo.fecha, p_vence: saldo.vence, p_nota: saldo.nota };
    const { error } = saleId
      ? await db.rpc("editar_saldo_inicial", { p_sale_id: saleId, ...args })
      : await db.rpc("registrar_saldo_inicial", { p_customer_id: customerId, ...args });
    if (error) throw new Error(error.message ?? "No se pudo guardar la deuda de inicio");
    return null;
  });
}
