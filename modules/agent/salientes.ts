import "server-only";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { textoSaliente, type MensajeSaliente } from "@/lib/wa-saliente";
import type { EventoIdentidad } from "@/lib/wa-identidad";
import { resolverRemitente } from "./identidad";
import { guardarMensaje } from "./memoria";
import { atiendeTaller } from "./taller";
import { marcarCobranza } from "./handoff";
import { esCobranza } from "./secciones";

// Kapso can report our own message before the send call has returned its id.
const ESPERA_MS = 5000;

/**
 * Put in the thread what a person wrote outside the app: from the phone, or
 * from Kapso's inbox. It only records — the bot keeps driving the chat unless
 * someone takes it over here.
 */
export async function guardarSaliente(ev: EventoIdentidad & { message?: MensajeSaliente }): Promise<void> {
  const texto = textoSaliente(ev.message);
  if (!texto) return;
  if (ev.message!.kapso?.origin !== "business_app") await new Promise((r) => setTimeout(r, ESPERA_MS));

  const telefono = ev.conversation?.phone_number ?? "";
  // Shared number: the repair shop's chats are not ours to show.
  if (telefono && (await atiendeTaller(telefono))) return;
  const r = await resolverRemitente([ev]);
  if (!r) return;

  // Claiming the id decides: taken means the app sent it, or a retry.
  const { error } = await insforgeAdmin.database.from("wa_enviados").insert([{ wamid: ev.message!.id }]);
  if (error) {
    if (error.code !== "23505") console.error("guardarSaliente:", error.message);
    return;
  }
  await guardarMensaje(r.clave, "asesor", texto);
  if (esCobranza(texto)) await marcarCobranza(r.clave, true);
}
