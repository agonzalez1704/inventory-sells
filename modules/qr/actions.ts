"use server";

import { after } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { createInsForgeServerClient } from "@/lib/insforge/server";
import { assertPermiso, getPermisos } from "@/lib/auth/profile";
import { attempt, type ActionResult } from "@/lib/errors";
import { enviarPlantilla, enviarTexto } from "@/lib/kapso";
import { MARCA } from "@/lib/marca";
import { formatMXN } from "@/lib/money";
import { pushToUsers, usuariosConPermiso, usuariosConRol } from "@/lib/push";
import { urlBase } from "@/lib/url";

// Ruli only: the QR, the repartidor and the columns behind them live in Ruli's
// database.

export type Escaneo = {
  r:
    | "lectura"
    | "ya_tuya"
    | "asignada"
    | "de_otro"
    | "tomada"
    | "surtido"
    | "no_domicilio"
    | "no_lista"
    | "en_camino"
    | "de_otro_repartidor"
    | "entregada";
  sale_id: string;
  de?: string | null;
  quien?: string | null;
  estado?: string | null;
  asignacion?: string;
  /** en_camino: whether the customer's WhatsApp went out. */
  wa?: boolean;
  /** The scanner delivers (their links go to Mis entregas, not Ventas). */
  repartidor?: boolean;
};

const nombreDe = async (id: string | null | undefined) => {
  if (!id) return null;
  const { data } = await insforgeAdmin.database.from("profiles").select("full_name").eq("id", id).maybeSingle();
  return (data as { full_name: string | null } | null)?.full_name ?? null;
};

/** "Hola Beto, tu refacción va en camino" — to whoever ordered, else the customer. */
async function avisarEnCamino(saleId: string, repartidor: string | null, token: string): Promise<boolean> {
  const { data } = await insforgeAdmin.database
    .from("sales")
    .select("pidio_nombre, pidio_telefono, customer_name, customers(telefono, telefono_etiqueta)")
    .eq("id", saleId)
    .maybeSingle();
  const s = data as unknown as {
    pidio_nombre: string | null;
    pidio_telefono: string | null;
    customer_name: string | null;
    customers: { telefono: string | null; telefono_etiqueta: string | null } | null;
  } | null;
  const tel = (s?.pidio_telefono ?? s?.customers?.telefono ?? "").replace(/\D/g, "").slice(-10);
  const phone = process.env.KAPSO_PHONE_NUMBER_ID;
  if (tel.length !== 10 || !phone) return false;
  const nombre = (s?.pidio_nombre ?? s?.customers?.telefono_etiqueta ?? s?.customer_name ?? "").split(" ")[0] || "hola";
  const quien = repartidor?.split(" ")[0] ?? "nuestro repartidor";
  const enlace = `${urlBase()}/v/${token}`;
  try {
    // Outside the 24-hour window Meta only delivers an approved template.
    const plantilla = process.env.WA_PLANTILLA_EN_CAMINO;
    if (plantilla) await enviarPlantilla(phone, `52${tel}`, plantilla, [nombre, quien, enlace]);
    else
      await enviarTexto(
        phone,
        `52${tel}`,
        `Hola ${nombre}, tu refacción de ${MARCA.tienda.nombre} va en camino con ${quien}. Aquí ves en qué va: ${enlace}`,
      );
    return true;
  } catch (e) {
    console.error("avisarEnCamino failed:", e);
    return false;
  }
}

/** One scan of the ticket's QR by someone signed in. The database decides by role. */
export async function escanearVenta(token: string, forzar = false): Promise<ActionResult<Escaneo>> {
  return attempt("escanearVenta", async () => {
    const { userId } = await auth();
    if (!userId) throw new Error("No autenticado");
    const insforge = await createInsForgeServerClient();
    const { data, error } = await insforge.database.rpc("venta_escanear", { p_token: token, p_forzar: forzar });
    if (error) throw new Error(error.message ?? "No se pudo leer el QR");
    const e = data as Escaneo;
    e.repartidor = (await getPermisos(userId)).has("repartir");

    if (e.r === "asignada" && e.de && e.de !== "online") {
      const yo = await nombreDe(userId);
      after(() =>
        pushToUsers([e.de!], {
          title: "Una venta pasó a otro vendedor",
          body: `${yo ?? "Otro vendedor"} escaneó el ticket y la venta ya cuenta para él.`,
          url: `/ventas?venta=${e.sale_id}`,
          tag: `pasada-${e.sale_id}`,
        }),
      );
    }
    if (e.r === "en_camino") {
      const yo = await nombreDe(userId);
      e.wa = await avisarEnCamino(e.sale_id, yo, token);
      const { data: s } = await insforgeAdmin.database.from("sales").select("sold_by, customer_name").eq("id", e.sale_id).maybeSingle();
      const venta = s as { sold_by: string | null; customer_name: string | null } | null;
      if (venta?.sold_by && venta.sold_by !== "online")
        after(() =>
          pushToUsers([venta.sold_by!], {
            title: `En camino · ${venta.customer_name ?? "Mostrador"}`,
            body: `Salió con ${yo ?? "el repartidor"}.${e.wa ? " Al cliente le llegó WhatsApp." : ""}`,
            url: `/fiados?fiado=${e.sale_id}`,
            tag: `camino-${e.sale_id}`,
          }),
        );
    }
    revalidatePath("/entregas");
    revalidatePath("/surtido");
    return e;
  });
}

export async function deshacerAsignacion(asignacionId: string): Promise<ActionResult> {
  return attempt("deshacerAsignacion", async () => {
    const insforge = await createInsForgeServerClient();
    const { error } = await insforge.database.rpc("venta_deshacer_asignacion", { p_asig: asignacionId });
    if (error) throw new Error(error.message ?? "No se pudo deshacer");
    revalidatePath("/entregas");
    return null;
  });
}

export async function marcarEntregada(saleId: string, recibio: string): Promise<ActionResult> {
  return attempt("marcarEntregada", async () => {
    const insforge = await createInsForgeServerClient();
    const { error } = await insforge.database.rpc("entrega_marcar", { p_sale_id: saleId, p_recibio: recibio });
    if (error) throw new Error(error.message ?? "No se pudo marcar");
    revalidatePath("/entregas");
    return null;
  });
}

export type MetodoCobro = "efectivo" | "transferencia" | "tarjeta";

/**
 * Collected on delivery: a REPORT, not a payment. The note stays pending until
 * caja confirms the cash was handed in, or whoever checks the bank confirms the
 * transfer/card payment (they see it in the morning report).
 */
export async function cobrarEntrega(saleId: string, metodo: MetodoCobro): Promise<ActionResult> {
  return attempt("cobrarEntrega", async () => {
    const { userId } = await auth();
    const insforge = await createInsForgeServerClient();
    const { data, error } = await insforge.database.rpc("entrega_cobrar", { p_sale_id: saleId, p_metodo: metodo });
    if (error) throw new Error(error.message ?? "No se pudo reportar el cobro");
    if (metodo === "efectivo") {
      const caja = await usuariosConPermiso("caja_cuadre");
      const para = (caja.length ? caja : await usuariosConRol(["dueno"])).filter((id) => id !== userId);
      const [yo, { data: r }, { data: s }] = await Promise.all([
        nombreDe(userId),
        insforgeAdmin.database.from("cobro_reportes").select("monto_cents").eq("sale_id", saleId).eq("estado", "reportado").maybeSingle(),
        insforgeAdmin.database.from("sales").select("customer_name").eq("id", saleId).maybeSingle(),
      ]);
      const monto = (r as { monto_cents: number } | null)?.monto_cents ?? 0;
      const cliente = (s as { customer_name: string | null } | null)?.customer_name ?? "Mostrador";
      after(() =>
        pushToUsers(para, {
          title: `Efectivo por recibir · ${cliente}`,
          body: `${yo ?? "El repartidor"} cobró ${formatMXN(monto)} en efectivo. Confírmalo cuando te lo entregue.`,
          url: "/cobros",
          tag: `cobro-${saleId}`,
        }),
      );
    }
    revalidatePath("/entregas");
    revalidatePath("/fiados");
    revalidatePath("/cobros");
    return null;
  });
}

async function resolverCobro(fn: "cobro_confirmar" | "cobro_rechazar", reporteId: string, metodo?: MetodoCobro): Promise<ActionResult> {
  return attempt(fn, async () => {
    const { userId } = await auth();
    const insforge = await createInsForgeServerClient();
    const { data, error } = await insforge.database.rpc(fn, fn === "cobro_confirmar" ? { p_reporte: reporteId, p_metodo: metodo ?? null } : { p_reporte: reporteId });
    if (error) throw new Error(error.message ?? "No se pudo resolver el cobro");
    const repartidor = data as string | null;
    if (fn === "cobro_rechazar") {
      const [yo, { data: r }, duenos] = await Promise.all([
        nombreDe(userId),
        insforgeAdmin.database.from("cobro_reportes").select("sale_id, monto_cents, metodo, sales(customer_name)").eq("id", reporteId).maybeSingle(),
        usuariosConRol(["dueno"]),
      ]);
      const rep = r as unknown as { sale_id: string; monto_cents: number; metodo: string; sales: { customer_name: string | null } | null } | null;
      const quien = await nombreDe(repartidor);
      const para = [...new Set([repartidor, ...duenos].filter((id): id is string => !!id && id !== userId))];
      if (rep && para.length)
        after(() =>
          pushToUsers(para, {
            title: `Cobro no recibido · ${rep.sales?.customer_name ?? "Mostrador"}`,
            body: `${yo ?? "Alguien"} dice que no recibió los ${formatMXN(rep.monto_cents)} en ${rep.metodo} que reportó ${quien ?? "el repartidor"}. La nota sigue pendiente.`,
            url: `/fiados?fiado=${rep.sale_id}`,
            tag: `cobro-no-${rep.sale_id}`,
          }),
        );
    }
    revalidatePath("/fiados");
    revalidatePath("/ventas");
    revalidatePath("/mis-ventas");
    revalidatePath("/entregas");
    revalidatePath("/cobros");
    return null;
  });
}

export async function confirmarCobro(reporteId: string, metodo: MetodoCobro): Promise<ActionResult> {
  return resolverCobro("cobro_confirmar", reporteId, metodo);
}

export async function rechazarCobro(reporteId: string): Promise<ActionResult> {
  return resolverCobro("cobro_rechazar", reporteId);
}

/** Delivered but not paid: the note stays pending and its seller hears it now. */
export async function avisarNoPago(saleId: string): Promise<ActionResult> {
  return attempt("avisarNoPago", async () => {
    const userId = await assertPermiso("repartir");
    const { data: s } = await insforgeAdmin.database
      .from("sales")
      .select("sold_by, customer_name, repartidor_id, cobro_al_entregar, status")
      .eq("id", saleId)
      .maybeSingle();
    const v = s as { sold_by: string | null; customer_name: string | null; repartidor_id: string | null; cobro_al_entregar: boolean; status: string } | null;
    if (!v || v.repartidor_id !== userId || !v.cobro_al_entregar || v.status !== "pending") throw new Error("No puedes avisar de esta entrega");
    if (!v.sold_by || v.sold_by === "online") throw new Error("Esta nota no tiene vendedor");
    const yo = await nombreDe(userId);
    await pushToUsers([v.sold_by], {
      title: `No pagó · ${v.customer_name ?? "Mostrador"}`,
      body: `${yo ?? "El repartidor"} entregó pero no le pagaron. La nota sigue pendiente.`,
      url: `/fiados?fiado=${saleId}`,
      tag: `nopago-${saleId}`,
    });
    return null;
  });
}

export type Entrega = {
  id: string;
  token: string;
  cliente: string;
  direccion: string | null;
  recibe: string | null;
  ruta: string | null;
  credito: boolean;
  /** Paid to the repartidor on delivery: still to collect, or already collected. */
  cobrar: boolean;
  cobrada: boolean;
  /** Reported by the repartidor, not confirmed yet. */
  reportado: { metodo: string; monto_cents: number } | null;
  total_cents: number;
  en_camino_at: string | null;
  entregada_at: string | null;
  piezas: { nombre: string; qty: number }[];
};

/** The repartidor's own deliveries: on the way, and what they handed over today. */
export async function misEntregas(): Promise<Entrega[]> {
  const userId = await assertPermiso("repartir");
  const hoy = new Date(Date.now() - 18 * 3_600_000).toISOString();
  const { data } = await insforgeAdmin.database
    .from("sales")
    .select("id, qr_token, status, cobro_al_entregar, customer_name, total_cents, entrega_direccion, entrega_recibe, entrega_ruta, en_camino_at, entregada_at, sale_items(qty, products(name)), cobro_reportes(metodo, monto_cents, estado)")
    .eq("repartidor_id", userId)
    .or(`entregada_at.is.null,entregada_at.gte.${hoy}`)
    .neq("status", "void")
    .order("en_camino_at", { ascending: false })
    .limit(50);
  return ((data ?? []) as unknown as {
    id: string;
    qr_token: string;
    status: string;
    cobro_al_entregar: boolean;
    customer_name: string | null;
    total_cents: number;
    entrega_direccion: string | null;
    entrega_recibe: string | null;
    entrega_ruta: string | null;
    en_camino_at: string | null;
    entregada_at: string | null;
    sale_items: { qty: number; products: { name: string } | null }[];
    cobro_reportes: { metodo: string; monto_cents: number; estado: string }[] | null;
  }[]).map((s) => ({
    id: s.id,
    token: s.qr_token,
    cliente: s.customer_name ?? "Mostrador",
    direccion: s.entrega_direccion,
    recibe: s.entrega_recibe,
    ruta: s.entrega_ruta,
    credito: s.status === "pending" && !s.cobro_al_entregar,
    cobrar: s.status === "pending" && s.cobro_al_entregar,
    cobrada: s.status === "completed" && s.cobro_al_entregar,
    reportado: (s.cobro_reportes ?? []).find((r) => r.estado === "reportado") ?? null,
    total_cents: s.total_cents,
    en_camino_at: s.en_camino_at,
    entregada_at: s.entregada_at,
    piezas: (s.sale_items ?? []).map((i) => ({ nombre: i.products?.name ?? "Pieza", qty: Number(i.qty) })),
  }));
}
