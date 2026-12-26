import "server-only";
import { insforgeAdmin } from "@/lib/insforge/admin";

const DB = insforgeAdmin.database;

// Whether the bot is still driving a conversation, or a human took over.
export async function estadoConversacion(
  numero: string,
): Promise<"bot" | "asesor"> {
  const { data } = await DB.from("conversaciones")
    .select("estado")
    .eq("numero", numero)
    .maybeSingle();
  return (data as { estado?: string } | null)?.estado === "asesor"
    ? "asesor"
    : "bot";
}

/** File the chat under Cobranza, or take it out. Who drives it doesn't change. */
export async function marcarCobranza(numero: string, si: boolean): Promise<void> {
  const cobranza_at = si ? new Date().toISOString() : null;
  const { data, error } = await DB.from("conversaciones").update({ cobranza_at }).eq("numero", numero).select("numero");
  if (error) throw new Error(error.message ?? "No se pudo cambiar la sección");
  // Chats nobody ever took have no row yet.
  if (si && !data?.length) {
    const { error: e } = await DB.from("conversaciones").insert([{ numero, cobranza_at }]);
    if (e) throw new Error(e.message ?? "No se pudo cambiar la sección");
  }
}

// Flag a conversation for a human (exists-check upsert, since the SDK has no
// portable upsert). Pauses the bot for this number.
export async function marcarAsesor(
  numero: string,
  motivo: string,
  ultimoTexto: string,
): Promise<void> {
  const fila = {
    estado: "asesor",
    motivo,
    ultimo_texto: ultimoTexto,
    handoff_at: new Date().toISOString(),
  };
  const { data: existe } = await DB.from("conversaciones")
    .select("numero")
    .eq("numero", numero)
    .maybeSingle();
  if (existe) {
    await DB.from("conversaciones").update(fila).eq("numero", numero);
  } else {
    await DB.from("conversaciones").insert([{ numero, ...fila }]);
  }
}
