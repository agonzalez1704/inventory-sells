"use server";

import { after } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { createInsForgeServerClient } from "@/lib/insforge/server";
import { assertPermiso, getPermisos, getProfile } from "@/lib/auth/profile";
import { attempt, type ActionResult } from "@/lib/errors";
import { enviarPlantilla, enviarTexto } from "@/lib/kapso";
import { MARCA } from "@/lib/marca";
import { resolverRemitente } from "@/modules/agent/identidad";
import { guardarMensaje } from "@/modules/agent/memoria";
import { formatMXN } from "@/lib/money";
import { pushToUsers, usuariosConPermiso, usuariosConRol } from "@/lib/push";
import { urlBase } from "@/lib/url";
import { rutaA } from "./ruta";
import { mapaDe, minutosDesde, ultimaPosicion } from "./posicion";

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
  /** en_camino: where it goes, for the "Es tuya" screen. */
  destino?: Destino;
};

export type Destino = {
  yo: string | null;
  folio: string;
  cliente: string;
  direccion: string | null;
  recibe: string | null;
  /** A link that opens directions in the phone's maps app. */
  ruta: string | null;
  vendedor: string | null;
  /** Collected on delivery: the amount. Null when on credit or already paid. */
  cobrar_cents: number | null;
};

async function destinoDe(saleId: string, yo: string | null): Promise<Destino | undefined> {
  const { data } = await insforgeAdmin.database
    .from("sales")
    .select("id, status, cobro_al_entregar, total_cents, customer_name, sold_by, entrega_direccion, entrega_recibe, customers(ubicacion)")
    .eq("id", saleId)
    .maybeSingle();
  const s = data as unknown as {
    id: string;
    status: string;
    cobro_al_entregar: boolean;
    total_cents: number;
    customer_name: string | null;
    sold_by: string | null;
    entrega_direccion: string | null;
    entrega_recibe: string | null;
    customers: { ubicacion: string | null } | null;
  } | null;
  if (!s) return undefined;
  return {
    yo,
    folio: s.id.replace(/-/g, "").slice(0, 8).toUpperCase(),
    cliente: s.customer_name ?? "Mostrador",
    direccion: s.entrega_direccion,
    recibe: s.entrega_recibe,
    ruta: rutaA(s.customers?.ubicacion, s.entrega_direccion),
    vendedor: s.sold_by && s.sold_by !== "online" ? await nombreDe(s.sold_by) : null,
    cobrar_cents: s.status === "pending" && s.cobro_al_entregar ? s.total_cents : null,
  };
}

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
  const texto = `Hola ${nombre}, tu refacción de ${MARCA.tienda.nombre} va en camino con ${quien}. Aquí ves en qué va: ${enlace}`;
  try {
    // Outside the 24-hour window Meta only delivers an approved template.
    const plantilla = process.env.WA_PLANTILLA_EN_CAMINO;
    if (plantilla) await enviarPlantilla(phone, `52${tel}`, plantilla, [nombre, quien, enlace]);
    else await enviarTexto(phone, `52${tel}`, texto);
    // In the bandeja like anything we wrote. It already went out, so failing to
    // record it must not report it as unsent.
    const r = await resolverRemitente([{ conversation: { phone_number: `52${tel}` } }]).catch(() => null);
    if (r) await guardarMensaje(r.clave, "asesor", texto);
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
      [e.wa, e.destino] = await Promise.all([avisarEnCamino(e.sale_id, yo, token), destinoDe(e.sale_id, yo)]);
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

/**
 * The seller packed it and left it at the counter: repartidores may take it
 * now, and each one hears it. lista=false takes it back while nobody took it.
 */
export async function marcarListaReparto(saleId: string, lista = true): Promise<ActionResult> {
  return attempt("marcarListaReparto", async () => {
    const { userId } = await auth();
    const insforge = await createInsForgeServerClient();
    const { data, error } = await insforge.database.rpc("entrega_lista", { p_sale_id: saleId, p_lista: lista });
    if (error) throw new Error(error.message ?? "No se pudo marcar");
    if (lista) {
      const cliente = (data as string | null) ?? "Mostrador";
      const { data: s } = await insforgeAdmin.database.from("sales").select("entrega_direccion, entrega_ruta").eq("id", saleId).maybeSingle();
      const v = s as { entrega_direccion: string | null; entrega_ruta: string | null } | null;
      after(async () => {
        const repartidores = (await usuariosConRol(["repartidor"])).filter((id) => id !== userId);
        if (!repartidores.length) return;
        await pushToUsers(repartidores, {
          title: `Lista para recoger${v?.entrega_ruta === "expres" ? " · exprés" : ""}`,
          body: `${cliente}${v?.entrega_direccion ? ` · ${v.entrega_direccion}` : ""}. Escanea el ticket en mostrador para llevártela.`,
          url: "/entregas",
          tag: `lista-${saleId}`,
        });
      });
    }
    revalidatePath("/entregas");
    revalidatePath("/ventas");
    revalidatePath("/fiados");
    revalidatePath("/mis-ventas");
    return null;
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
  /** Directions in the phone's maps app. */
  mapa: string | null;
};

/** Ready at the counter, nobody took it yet: any repartidor may scan it. */
export type PorRecoger = {
  id: string;
  cliente: string;
  direccion: string | null;
  ruta: string | null;
  cobrar: boolean;
  total_cents: number;
  lista_at: string;
  piezas: number;
};

export type MisEntregas = {
  mias: Entrega[];
  porRecoger: PorRecoger[];
  /** Cash reported by this repartidor that nobody confirmed yet: what they carry. */
  efectivo_cents: number;
};

/** The repartidor's day: what waits at the counter, on the way, handed over today. */
export async function misEntregas(): Promise<MisEntregas> {
  const userId = await assertPermiso("repartir");
  const hoy = new Date(Date.now() - 18 * 3_600_000).toISOString();
  const [{ data }, { data: libres }, { data: efectivo }] = await Promise.all([
    insforgeAdmin.database
      .from("sales")
      .select("id, qr_token, status, cobro_al_entregar, customer_name, total_cents, entrega_direccion, entrega_recibe, entrega_ruta, en_camino_at, entregada_at, sale_items(qty, products(name)), cobro_reportes(metodo, monto_cents, estado), customers(ubicacion)")
      .eq("repartidor_id", userId)
      .or(`entregada_at.is.null,entregada_at.gte.${hoy}`)
      .neq("status", "void")
      .order("en_camino_at", { ascending: false })
      .limit(50),
    insforgeAdmin.database
      .from("sales")
      .select("id, status, cobro_al_entregar, customer_name, total_cents, entrega_direccion, entrega_ruta, lista_reparto_at, sale_items(qty)")
      .not("lista_reparto_at", "is", null)
      .is("repartidor_id", null)
      .is("entregada_at", null)
      .neq("status", "void")
      .order("lista_reparto_at", { ascending: true })
      .limit(30),
    insforgeAdmin.database.from("cobro_reportes").select("monto_cents").eq("por", userId).eq("estado", "reportado").eq("metodo", "efectivo"),
  ]);
  const mias = ((data ?? []) as unknown as {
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
    customers: { ubicacion: string | null } | null;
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
    mapa: rutaA(s.customers?.ubicacion, s.entrega_direccion),
  }));
  const porRecoger = ((libres ?? []) as unknown as {
    id: string;
    status: string;
    cobro_al_entregar: boolean;
    customer_name: string | null;
    total_cents: number;
    entrega_direccion: string | null;
    entrega_ruta: string | null;
    lista_reparto_at: string;
    sale_items: { qty: number }[];
  }[]).map((s) => ({
    id: s.id,
    cliente: s.customer_name ?? "Mostrador",
    direccion: s.entrega_direccion,
    ruta: s.entrega_ruta,
    cobrar: s.status === "pending" && s.cobro_al_entregar,
    total_cents: s.total_cents,
    lista_at: s.lista_reparto_at,
    piezas: (s.sale_items ?? []).reduce((n, i) => n + Number(i.qty), 0),
  }));
  const efectivo_cents = ((efectivo ?? []) as { monto_cents: number }[]).reduce((n, r) => n + r.monto_cents, 0);
  return { mias, porRecoger, efectivo_cents };
}

/** The repartidor's phone, every ~20 s while it has something en camino.
 *  false = nothing en camino any more: stop sending. */
export async function enviarPosicion(p: {
  lat: number;
  lng: number;
  precision?: number | null;
  velocidad?: number | null;
  rumbo?: number | null;
}): Promise<ActionResult<boolean>> {
  return attempt("enviarPosicion", async () => {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) throw new Error("Ubicación inválida");
    const n = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : x);
    const insforge = await createInsForgeServerClient();
    const { data, error } = await insforge.database.rpc("reparto_posicion", {
      p_lat: p.lat,
      p_lng: p.lng,
      p_precision: n(p.precision),
      p_velocidad: n(p.velocidad),
      p_rumbo: n(p.rumbo),
    });
    if (error) throw new Error(error.message ?? "No se pudo enviar la ubicación");
    return data === true;
  });
}

export type DondeVa = { mapa: string; hace_min: number; precision_m: number | null } | null;

/** Staff: where the repartidor carrying this sale was last seen. */
export async function dondeVa(saleId: string): Promise<ActionResult<DondeVa>> {
  return attempt("dondeVa", async () => {
    const { userId } = await auth();
    if (!userId || !(await getProfile(userId))) throw new Error("Sin acceso");
    const { data } = await insforgeAdmin.database
      .from("sales")
      .select("repartidor_id, entregada_at")
      .eq("id", saleId)
      .maybeSingle();
    const s = data as { repartidor_id: string | null; entregada_at: string | null } | null;
    if (!s?.repartidor_id || s.entregada_at) return null;
    const p = await ultimaPosicion(s.repartidor_id);
    return p ? { mapa: mapaDe(p), hace_min: minutosDesde(p.at), precision_m: p.precision_m } : null;
  });
}
