import "server-only";

/**
 * The WhatsApp number is shared with the repair shop (iFound). Both apps get
 * every message, so only one may answer: before our agent replies, ask the
 * shop whether the number is one of its clients. Off when IFOUND_API_URL or
 * IFOUND_ROUTING_TOKEN is missing, and on any error or timeout we answer as
 * before — a client is better served twice than not at all.
 */
export async function atiendeTaller(telefono: string, timeoutMs = 1500): Promise<boolean> {
  const url = process.env.IFOUND_API_URL;
  const token = process.env.IFOUND_ROUTING_TOKEN;
  if (!url || !token || !telefono) return false;
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/api/whatsapp/owner`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ phone: telefono }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { owner?: string | null };
    return data.owner === "taller";
  } catch (err) {
    console.error("atiendeTaller falló, contesta Fiable:", err);
    return false;
  }
}
