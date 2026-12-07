import "server-only";
import { MARCA } from "@/lib/marca";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { ultimos10 } from "./cuenta";

/** The text the checkout pre-fills in WhatsApp. The webhook reads it back. */
export const textoEntrada = (codigo: string) => `Entrar a mi cuenta de ${MARCA.tienda.nombre}: ${codigo}`;

/**
 * A WhatsApp message carrying a store login code. Returns the reply to send, or
 * null when the message is not a login (the agent handles it as usual). The
 * code only counts from the number the customer typed in the checkout.
 */
export async function verificarEntradaTienda(telefono: string, texto: string): Promise<string | null> {
  if (MARCA.id !== "ruli") return null;
  const m = /entrar a mi cuenta[^\d]*(\d{6})\b/i.exec(texto);
  if (!m) return null;

  const desde = new Date(Date.now() - 15 * 60_000).toISOString();
  const { data } = await insforgeAdmin.database
    .from("tienda_logins")
    .update({ verificado_at: new Date().toISOString() })
    .eq("codigo", m[1])
    .eq("telefono", ultimos10(telefono))
    .is("verificado_at", null)
    .gte("created_at", desde)
    .select("id");

  return data?.length
    ? "Listo, ya entraste a tu cuenta. Regresa a la tienda para terminar tu compra."
    : "Ese código ya venció o no es de este número. Pide uno nuevo en la tienda (entra con este mismo WhatsApp).";
}
