// A message a person sent from the phone or Kapso's inbox, as the thread
// stores it. Pure, so scripts/check-saliente.ts can replay payloads.

export type MensajeSaliente = {
  id?: string;
  type?: string;
  text?: { body?: string };
  image?: { caption?: string };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  kapso?: { content?: string; origin?: string; transcript?: { text?: string } };
};

/** null = nothing to show (a reaction, a sticker, imported history). */
export function textoSaliente(m: MensajeSaliente | undefined): string | null {
  if (!m?.id || m.kapso?.origin === "history_sync") return null;
  const contenido = (m.kapso?.content ?? "").trim();
  switch (m.type) {
    case "reaction":
    case "sticker":
      return null;
    case "text":
      return (m.text?.body ?? contenido).trim() || null;
    case "image":
      return `[foto] ${m.image?.caption?.trim() || "Imagen"}`;
    case "video":
      return `[video] ${m.video?.caption?.trim() ?? ""}`.trim();
    case "document":
      return `[documento] ${m.document?.caption?.trim() || m.document?.filename || ""}`.trim();
    case "audio":
      return `[nota de voz] ${m.kapso?.transcript?.text?.trim() ?? ""}`.trim();
    default:
      // Templates, locations, contacts: Kapso's own reading of them.
      return contenido || (m.type ? `[${m.type}]` : null);
  }
}
