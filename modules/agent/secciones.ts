/** What a chat is about and who drives it. Ventas = a person; IA = the agent. */
export type Seccion = "compras" | "cobranza" | "ventas" | "ia";

export function seccionDe(c: { estado: "bot" | "asesor"; proveedor: string | null; cobranza: boolean }): Seccion {
  if (c.proveedor) return "compras";
  if (c.cobranza) return "cobranza";
  return c.estado === "asesor" ? "ventas" : "ia";
}

/** How Fiados words its WhatsApp messages; seeing one go out files the chat under Cobranza. */
export const FRASE_RECORDATORIO = "te recuerdo la nota del";
export const FRASE_ESTADO_CUENTA = "te comparto tu estado de cuenta";

export const esCobranza = (texto: string) =>
  texto.includes(FRASE_RECORDATORIO) || texto.includes(FRASE_ESTADO_CUENTA);
