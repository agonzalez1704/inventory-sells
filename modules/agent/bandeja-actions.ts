"use server";

import { mandarFotos } from "./fotos";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { MARCA } from "@/lib/marca";
import { assertPermiso } from "@/lib/auth/profile";
import { attempt, type ActionResult } from "@/lib/errors";
import { enviarTexto } from "@/lib/kapso";
import { cargarHistorial, guardarMensaje } from "./memoria";
import { estadoConversacion, marcarAsesor, marcarCobranza } from "./handoff";
import { esCobranza } from "./secciones";
import { detectarCliente } from "./cliente";
import { responderMensaje } from "./inventory-agent";

export type ConversacionBandeja = {
  clave: string;
  telefono: string | null;
  username: string | null;
  cliente_nombre: string | null;
  cliente_id: string | null;
  estado: "bot" | "asesor";
  motivo: string | null;
  ultimo_texto: string;
  ultimo_rol: "user" | "assistant" | "asesor";
  ultimo_at: string;
  mensajes: number;
  /** Who this number is within its customer ("Juan, mecánico"). */
  quien: string | null;
  /** Set when this number is a supplier's: the chat is about purchases. */
  proveedor: string | null;
  /** The person handling it, once someone takes it or answers from the app. */
  asesor_id: string | null;
  asesor: string | null;
  /** The chat is about what the customer owes. */
  cobranza: boolean;
};

export type MensajeBandeja = {
  id: string;
  rol: "user" | "assistant" | "asesor";
  contenido: string;
  created_at: string;
  /** The conversation (number) it belongs to. */
  numero: string;
};

/** Every conversation, newest first — not only the ones the agent escalated. */
export async function listarConversaciones(): Promise<ConversacionBandeja[]> {
  await assertPermiso("pos_vender");
  const { data } = await insforgeAdmin.database.rpc("wa_bandeja", { p_limite: 500 });
  const convs = ((data ?? []) as ConversacionBandeja[]).map((c) => ({
    ...c,
    mensajes: Number(c.mensajes),
  }));
  const DB = insforgeAdmin.database;
  const [etiquetas, { data: provs }, { data: llevan }] = await Promise.all([
    etiquetasDe([...new Set(convs.map((c) => c.cliente_id).filter((x): x is string => !!x))]),
    DB.from("proveedores").select("nombre, telefono").not("telefono", "is", null),
    DB.from("conversaciones").select("numero, asesor_id, cobranza_at").or("asesor_id.not.is.null,cobranza_at.not.is.null"),
  ]);
  const proveedores = new Map(
    ((provs ?? []) as { nombre: string; telefono: string }[]).filter((p) => diez(p.telefono).length === 10).map((p) => [diez(p.telefono), p.nombre]),
  );
  const marcas = (llevan ?? []) as { numero: string; asesor_id: string | null; cobranza_at: string | null }[];
  const lleva = new Map(marcas.filter((x) => x.asesor_id).map((x) => [x.numero, x.asesor_id!]));
  const cobranza = new Set(marcas.filter((x) => x.cobranza_at).map((x) => x.numero));
  const { data: perfiles } = lleva.size
    ? await DB.from("profiles").select("id, full_name").in("id", [...new Set(lleva.values())])
    : { data: [] };
  const nombre = new Map(((perfiles ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name]));
  return convs.map((c) => ({
    ...c,
    proveedor: proveedores.get(diez(c.telefono ?? c.clave)) ?? null,
    asesor_id: lleva.get(c.clave) ?? null,
    asesor: lleva.has(c.clave) ? (nombre.get(lleva.get(c.clave)!) ?? "Asesor") : null,
    cobranza: cobranza.has(c.clave),
    quien: c.cliente_id ? (etiquetas.get(`${c.cliente_id}:${diez(c.telefono ?? c.clave)}`) ?? null) : null,
  }));
}

const diez = (t: string) => t.replace(/\D/g, "").slice(-10);

// "customer:last 10 digits" → the label the shop gave that number. A workshop's
// mechanics each write from their own phone; the inbox groups them under the
// workshop and names who wrote.
async function etiquetasDe(ids: string[]): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  if (!ids.length) return m;
  const [{ data: extras }, { data: principales }] = await Promise.all([
    insforgeAdmin.database.from("customer_phones").select("customer_id, telefono, etiqueta").in("customer_id", ids),
    // Fiable's database has no telefono_etiqueta column.
    MARCA.id === "ruli"
      ? insforgeAdmin.database.from("customers").select("id, telefono, telefono_etiqueta").in("id", ids)
      : insforgeAdmin.database.from("customers").select("id, telefono").in("id", ids),
  ]);
  for (const p of (principales ?? []) as { id: string; telefono: string | null; telefono_etiqueta: string | null }[])
    if (p.telefono) m.set(`${p.id}:${diez(p.telefono)}`, p.telefono_etiqueta || "Principal");
  for (const p of (extras ?? []) as { customer_id: string; telefono: string; etiqueta: string | null }[])
    if (p.etiqueta) m.set(`${p.customer_id}:${diez(p.telefono)}`, p.etiqueta);
  return m;
}

const PAGINA = 200;

/**
 * One customer's thread, every number it writes from, oldest first: the newest
 * page, or the page before `antesDe`. `hayMas` = there is older history.
 */
export async function verHilo(
  claves: string[],
  antesDe?: string,
): Promise<{ mensajes: MensajeBandeja[]; hayMas: boolean }> {
  await assertPermiso("pos_vender");
  if (!claves.length) return { mensajes: [], hayMas: false };
  let q = insforgeAdmin.database
    .from("wa_mensajes")
    .select("id, rol, contenido, created_at, numero")
    .in("numero", claves);
  if (antesDe) q = q.lt("created_at", antesDe);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(PAGINA + 1);
  if (error) throw new Error(error.message ?? "No se pudieron leer los mensajes");
  const filas = (data ?? []) as MensajeBandeja[];
  return { mensajes: filas.slice(0, PAGINA).reverse(), hayMas: filas.length > PAGINA };
}

/**
 * Take the conversation over, or hand it back to the agent.
 *
 * Writes the same row the agent's own escalation writes, so the webhook's
 * existing "is a human driving this?" check keeps working untouched — the bot
 * stops replying the moment this returns.
 */
export async function tomarConversacion(
  clave: string,
  tomar: boolean,
): Promise<ActionResult<null>> {
  return attempt("tomarConversacion", async () => {
    const userId = await assertPermiso("pos_vender");
    const { error } = await insforgeAdmin.database.rpc("wa_tomar", {
      p_clave: clave,
      p_tomar: tomar,
      p_motivo: tomar ? "Un asesor tomó la conversación" : null,
    });
    if (error) throw new Error(error.message ?? "No se pudo cambiar el control");
    await ponerAsesor(clave, tomar ? userId : null);
    return null;
  });
}

/** Move a chat to Cobranza, or back to where it was. */
export async function ponerCobranza(clave: string, si: boolean): Promise<ActionResult<null>> {
  return attempt("ponerCobranza", async () => {
    await assertPermiso("pos_vender");
    await marcarCobranza(clave, si);
    return null;
  });
}

async function ponerAsesor(clave: string, userId: string | null): Promise<void> {
  const { error } = await insforgeAdmin.database.from("conversaciones").update({ asesor_id: userId }).eq("numero", clave);
  if (error) throw new Error(error.message ?? "No se guardó quién lleva la conversación");
}

/**
 * Reply as a human, through the shop's own WhatsApp number.
 *
 * Taking over first is deliberate rather than a nicety: if the bot were still
 * driving, the customer's next message would get an automatic answer on top of
 * what a person just wrote, and the two would talk over each other.
 *
 * The message is stored with rol 'asesor' so later readings can tell what the
 * agent said from what a person said — which is the whole point of reviewing
 * old conversations to fix the prompt.
 */
export async function responder(
  clave: string,
  texto: string,
): Promise<ActionResult<null>> {
  return attempt("responder", async () => {
    const userId = await assertPermiso("pos_vender");
    const cuerpo = texto.trim();
    if (!cuerpo) throw new Error("Escribe un mensaje");

    const { telefono, bsuid } = await contactoDe(clave);

    await insforgeAdmin.database.rpc("wa_tomar", {
      p_clave: clave,
      p_tomar: true,
      p_motivo: "Un asesor respondió desde la app",
    });
    // Whoever answers is the one handling it. Not worth losing the reply over.
    await ponerAsesor(clave, userId).catch((e) => console.error("responder:", e));

    await enviarTexto(numeroWhatsApp(), telefono, cuerpo, bsuid || undefined);
    await guardarMensaje(clave, "asesor", cuerpo);
    // The message is out: a failed label must not read as a failed send.
    if (esCobranza(cuerpo)) await marcarCobranza(clave, true).catch((e) => console.error("responder:", e));
    return null;
  });
}

// Where to send from, and to whom. Conversations that predate identity tracking
// only have the key, which was seeded from the phone number — so it is still a
// usable address.
async function contactoDe(clave: string): Promise<{ telefono: string; bsuid: string }> {
  const { data } = await insforgeAdmin.database
    .from("wa_identidades")
    .select("telefono, bsuid")
    .eq("clave", clave)
    .maybeSingle();
  const id = data as { telefono: string | null; bsuid: string | null } | null;
  const telefono = id?.telefono ?? (/^\d{10,15}$/.test(clave) ? clave : "");
  const bsuid = id?.bsuid ?? "";
  if (!telefono && !bsuid) throw new Error("No tengo cómo contactar a este número desde la app");
  return { telefono, bsuid };
}

function numeroWhatsApp(): string {
  const id = process.env.KAPSO_PHONE_NUMBER_ID ?? "";
  if (!id) throw new Error("Falta configurar el número de WhatsApp");
  return id;
}

/**
 * Answer the customer's last message again, after teaching the agent what it
 * missed — "Guardar y contestar". Same path as a webhook reply: the agent
 * reads what it was just taught, the answer goes out through Kapso and into
 * the thread.
 */
export async function contestarDeNuevo(clave: string): Promise<ActionResult<{ texto: string }>> {
  return attempt("contestarDeNuevo", async () => {
    await assertPermiso("admin_total");
    if ((await estadoConversacion(clave)) === "asesor")
      throw new Error("La conversación la tiene un asesor: devuélvela al bot para que conteste");
    const { telefono, bsuid } = await contactoDe(clave);
    const historial = await cargarHistorial(clave, 10);
    // Re-answer the customer's message, not continue after the miss.
    while (historial.length && historial.at(-1)!.role === "assistant") historial.pop();
    const ultimo = historial.at(-1)?.content;
    if (!ultimo) throw new Error("No hay mensaje reciente del cliente que contestar (más de 6 horas)");
    const cliente = await detectarCliente(telefono);
    const { texto, escalar, fotos, guardar } = await responderMensaje(historial, clave, cliente, { correccion: true });
    await enviarTexto(numeroWhatsApp(), telefono, texto, bsuid || undefined);
    await guardarMensaje(clave, "assistant", guardar);
    await mandarFotos(numeroWhatsApp(), telefono, clave, fotos, bsuid || undefined);
    if (escalar) await marcarAsesor(clave, escalar.motivo, ultimo);
    return { texto };
  });
}
