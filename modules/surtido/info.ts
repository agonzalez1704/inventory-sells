// Shared by server pages and the client panels: no directive on purpose.

/** How a sale leaves the shop and where its picking stands (Ruli only). */
export type SurtidoInfo = {
  canal?: string | null;
  /** The ticket QR's key. */
  qr_token?: string | null;
  entrega?: "presencial" | "domicilio" | null;
  entrega_direccion?: string | null;
  entrega_recibe?: string | null;
  entrega_ruta?: "ruta" | "expres" | null;
  /** The repartidor collects it on delivery. */
  cobro_al_entregar?: boolean | null;
  surtido_estado?: "por_tomar" | "surtiendo" | "surtida" | null;
  surtido_desde?: string | null;
  /** Names, resolved by the page. */
  surtidor?: string | null;
  surtida_por_nombre?: string | null;
  /** Online credit order nobody has taken yet. */
  sin_vendedor?: boolean;
  /** The viewer is the seller who owns it. */
  mia?: boolean;
  /** The seller left it packed at the counter: repartidores may take it. */
  lista_reparto_at?: string | null;
  /** The repartidor who took it, resolved by conSurtido. */
  repartidor_id?: string | null;
  repartidor?: string | null;
  entregada_at?: string | null;
  /** The repartidor says they collected; waiting for someone to confirm. */
  cobro_reporte?: { id: string; por: string | null; metodo: string; monto_cents: number; at: string } | null;
};

type ReporteRaw = { id: string; por: string; metodo: string; monto_cents: number; estado: string; created_at: string };

/** The raw columns a page selects to fill SurtidoInfo (plus canal, which pages already read). */
export const SURTIDO_COLS =
  "qr_token, entrega, entrega_direccion, entrega_recibe, entrega_ruta, cobro_al_entregar, surtido_estado, surtido_desde, surtidor_id, surtida_por, lista_reparto_at, repartidor_id, entregada_at, cobro_reportes(id, por, metodo, monto_cents, estado, created_at)";

/** Fill the names and flags from the raw row. */
export function conSurtido<
  T extends {
    sold_by?: string | null;
    surtidor_id?: string | null;
    surtida_por?: string | null;
    repartidor_id?: string | null;
    cobro_reportes?: ReporteRaw[] | null;
  },
>(
  s: T,
  nombre: (id: string) => string | null | undefined,
  yo: string,
): T & SurtidoInfo {
  return {
    ...s,
    surtidor: s.surtidor_id ? (nombre(s.surtidor_id) ?? null) : null,
    surtida_por_nombre: s.surtida_por ? (nombre(s.surtida_por) ?? null) : null,
    repartidor: s.repartidor_id ? (nombre(s.repartidor_id) ?? "repartidor") : null,
    sin_vendedor: s.sold_by === "online",
    mia: s.sold_by === yo,
    cobro_reporte: (() => {
      const r = (s.cobro_reportes ?? []).find((x) => x.estado === "reportado");
      return r ? { id: r.id, por: nombre(r.por) ?? null, metodo: r.metodo, monto_cents: r.monto_cents, at: r.created_at } : null;
    })(),
  };
}

const minutos = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));

export function surtidoTexto(s: SurtidoInfo): string | null {
  if (s.sin_vendedor) return "Pedido en línea · sin vendedor";
  if (s.repartidor) return `En camino · ${s.repartidor}`;
  if (s.lista_reparto_at) return "Lista para recoger";
  switch (s.surtido_estado) {
    case "por_tomar":
      return `Sin tomar${s.surtido_desde ? ` · ${minutos(s.surtido_desde)} min` : ""}`;
    case "surtiendo":
      return `Surtiendo · ${s.surtidor ?? "surtidor"}`;
    case "surtida":
      return s.entrega === "domicilio" ? "Surtida · márcala lista para recoger" : "Surtida · lista para entregar";
    default:
      return null;
  }
}
