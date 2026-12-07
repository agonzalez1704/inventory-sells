import "server-only";
import { insforgeAdmin } from "@/lib/insforge/admin";

export type ClienteDetectado = {
  id: string;
  nombre: string;
  tipo: string;
  descuento_pct: number;
  /** Every customer this number belongs to, when more than one (a freelance mechanic). */
  opciones?: { id: string; nombre: string }[];
};

// Resolve an incoming WhatsApp number to a registered customer via
// customer_phones_all (primary + extras, normalized). WhatsApp sends
// 521477…/52477… while the registry stores 10-digit local numbers, so we
// match on the LAST 10 digits — same rule as crear_cotizacion_whatsapp.
export async function detectarCliente(telefono: string): Promise<ClienteDetectado | null> {
  const norm = telefono.replace(/\D/g, "");
  if (norm.length < 10) return null;
  const last10 = norm.slice(-10);

  try {
    // Two plain queries: the view has no FK, so a PostgREST embed can't join it.
    const { data: hits } = await insforgeAdmin.database
      .from("customer_phones_all")
      .select("customer_id")
      .like("telefono_norm", `%${last10}`)
      // A freelance mechanic can be in several workshops: his own record first.
      .order("es_principal", { ascending: false })
      .limit(10);
    const ids = [...new Set(((hits ?? []) as { customer_id: string }[]).map((h) => h.customer_id))];
    if (!ids.length) return null;

    const { data } = await insforgeAdmin.database
      .from("customers")
      .select("id, nombre, tipo, descuento_pct, is_active, is_system")
      .in("id", ids);
    type Fila = { id: string; nombre: string; tipo: string; descuento_pct: number; is_active: boolean; is_system: boolean };
    // is_system = the walk-in "Mostrador" placeholder — not a real person.
    const vivos = ((data ?? []) as Fila[]).filter((c) => c.is_active && !c.is_system);
    const orden = ids.flatMap((id) => vivos.filter((c) => c.id === id));
    const cust = orden[0];
    if (!cust) return null;
    return {
      id: cust.id,
      nombre: cust.nombre,
      tipo: cust.tipo,
      descuento_pct: Number(cust.descuento_pct) || 0,
      ...(orden.length > 1 ? { opciones: orden.map((c) => ({ id: c.id, nombre: c.nombre })) } : {}),
    };
  } catch {
    return null; // detection is best-effort — never break the conversation
  }
}
