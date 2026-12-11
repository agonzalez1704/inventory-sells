import "server-only";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { mapaDe, minutosDesde, ultimaPosicion } from "./posicion";

/** What the ticket's QR shows anyone: no phone, address, debt or balance. */
export type VentaPublica = {
  id: string;
  credito: boolean;
  fecha: string;
  cliente: string;
  domicilio: boolean;
  total_cents: number;
  pasos: { label: string; at: string | null }[];
  items: { nombre: string; qty: number; total_cents: number }[];
  /** On its way and not delivered: the repartidor's last point (kept 30 min). */
  en_camino: boolean;
  rastreo: { repartidor: string | null; hace_min: number; mapa: string } | null;
};

/** Older than this, the point says more about a closed app than about the route. */
const RASTREO_MAX_MIN = 30;

export async function ventaPorToken(token: string): Promise<VentaPublica | null> {
  if (!/^[0-9a-f]{32}$/.test(token)) return null;
  const { data } = await insforgeAdmin.database
    .from("sales")
    .select(
      "id, status, created_at, customer_name, total_cents, entrega, surtido_estado, surtida_at, en_camino_at, entregada_at, repartidor_id, sale_items(qty, unit_price_cents, products(name))",
    )
    .eq("qr_token", token)
    .neq("status", "void")
    .maybeSingle();
  const s = data as unknown as {
    id: string;
    status: string;
    created_at: string;
    customer_name: string | null;
    total_cents: number;
    entrega: string | null;
    surtido_estado: string | null;
    surtida_at: string | null;
    en_camino_at: string | null;
    entregada_at: string | null;
    repartidor_id: string | null;
    sale_items: { qty: number; unit_price_cents: number; products: { name: string } | null }[];
  } | null;
  if (!s) return null;

  let repartidor: string | null = null;
  if (s.repartidor_id) {
    const { data: p } = await insforgeAdmin.database.from("profiles").select("full_name").eq("id", s.repartidor_id).maybeSingle();
    repartidor = ((p as { full_name: string | null } | null)?.full_name ?? "").split(" ")[0] || null;
  }
  const domicilio = s.entrega === "domicilio";
  const enCamino = domicilio && !!s.repartidor_id && !s.entregada_at;
  const pos = enCamino ? await ultimaPosicion(s.repartidor_id!) : null;
  const rastreo =
    pos && minutosDesde(pos.at) <= RASTREO_MAX_MIN ? { repartidor, hace_min: minutosDesde(pos.at), mapa: mapaDe(pos) } : null;
  const pasos: VentaPublica["pasos"] = [{ label: "Recibimos tu pedido", at: s.created_at }];
  if (s.surtido_estado) pasos.push({ label: "Surtido", at: s.surtida_at });
  if (domicilio) {
    pasos.push({ label: repartidor ? `En camino con ${repartidor}` : "En camino", at: s.en_camino_at });
    pasos.push({ label: "Entregado", at: s.entregada_at });
  }
  return {
    id: s.id,
    credito: s.status === "pending",
    fecha: s.created_at,
    cliente: s.customer_name ?? "Mostrador",
    domicilio,
    total_cents: s.total_cents,
    pasos,
    en_camino: enCamino,
    rastreo,
    items: (s.sale_items ?? []).map((i) => ({
      nombre: i.products?.name ?? "Pieza",
      qty: Number(i.qty),
      total_cents: Number(i.qty) * Number(i.unit_price_cents),
    })),
  };
}
