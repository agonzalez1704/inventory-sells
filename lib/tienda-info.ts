// Pure data and normalisation — no database client, so a client component can
// import the type and the empty value without dragging the server in. The
// reader lives in modules/config/lib.ts with the other config readers.
//
// Customer-facing commitments for the storefront: address, hours, delivery and
// warranty terms, and the address a courier quotes shipping from.
//
// These used to be a hard-coded constant, which meant Ruli's storefront
// promised Fiable's counter in León. They are one business's facts, not brand
// identity, so they live in that business's own database — config_negocio,
// which is where anything that should change without a redeploy already lives.
//
// No free-shipping threshold on purpose: at a 12.7% real margin and a $388
// average ticket (max ever: $1,680), giving away a ~$150 guía costs ~3x the
// margin of a typical order. Shipping is quoted per destination instead.

/** One place a customer (or their Uber) can pick an order up at. */
export type PuntoRecoger = {
  nombre: string | null;
  direccion: string;
  horario: string | null;
};

export type TiendaInfo = {
  entregaDias: string | null;
  garantiaDias: number | null;
  garantiaCondicion: string | null;
  /** The warranty policy as it should be PRINTED on a ticket. Free text so the
   *  shop can reword it without a deploy; empty falls back to the two fields
   *  above, which is what the storefront already promises. */
  ticketTerminos: string | null;
  /** What the ticket prints at the top, one line each: shop name, then
   *  whatever the shop wants under it (branch, address, phone, RFC). Empty
   *  falls back to the brand's own name and tagline. */
  ticketEncabezado: string | null;
  direccion: string | null;
  ciudad: string | null;
  horario: string | null;
  /** Pickup branches. Empty = single-location shop (use direccion/horario). */
  sucursales: PuntoRecoger[];
  /** Shipping origin. Without it the courier cannot quote. */
  origen: {
    cp: string;
    estado: string;
    municipio: string;
    colonia: string;
  } | null;
};

export const TIENDA_VACIA: TiendaInfo = {
  entregaDias: null,
  garantiaDias: null,
  garantiaCondicion: null,
  ticketTerminos: null,
  ticketEncabezado: null,
  direccion: null,
  ciudad: null,
  horario: null,
  sucursales: [],
  origen: null,
};

const texto = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s || null;
};

/**
 * Read and normalise the stored object.
 *
 * Every field is optional and validated on the way out rather than trusted:
 * this is jsonb written by a form, and a half-filled row must render as a
 * half-filled shop, not throw on a customer.
 */
export function normalizarTienda(raw: unknown): TiendaInfo {
  const o = (raw ?? {}) as Record<string, unknown>;
  const org = (o.origen ?? {}) as Record<string, unknown>;
  const cp = texto(org.cp);
  const estado = texto(org.estado);
  const municipio = texto(org.municipio);
  const colonia = texto(org.colonia);
  const dias = Number(o.garantiaDias);
  return {
    entregaDias: texto(o.entregaDias),
    // Left blank arrives as null or 0 (Number(null) is 0), and neither is a
    // promise to print: "0 días de garantía" reads as a threat.
    garantiaDias: Number.isFinite(dias) && dias > 0 ? Math.round(dias) : null,
    garantiaCondicion: texto(o.garantiaCondicion),
    ticketTerminos: texto(o.ticketTerminos),
    ticketEncabezado: texto(o.ticketEncabezado),
    direccion: texto(o.direccion),
    ciudad: texto(o.ciudad),
    horario: texto(o.horario),
    // A branch without an address is not somewhere to send an Uber — drop it.
    sucursales: (Array.isArray(o.sucursales) ? o.sucursales : [])
      .map((s) => {
        const b = (s ?? {}) as Record<string, unknown>;
        const direccion = texto(b.direccion);
        return direccion
          ? { nombre: texto(b.nombre), direccion, horario: texto(b.horario) }
          : null;
      })
      .filter((s): s is PuntoRecoger => s !== null),
    // All four or nothing: a partial origin produces a wrong quote rather than
    // no quote, and a wrong shipping price is charged to a real customer.
    origen: cp && estado && municipio && colonia ? { cp, estado, municipio, colonia } : null,
  };
}

/**
 * Where a courier or a customer navigates to for a pickup.
 *
 * Derived rather than stored: it is the address again, and two fields that must
 * agree eventually stop agreeing.
 */
export function mapsUrlDireccion(direccion: string): string {
  return (
    "https://www.google.com/maps/search/?api=1&query=" +
    encodeURIComponent(direccion)
  );
}

/**
 * Everywhere the customer picks up: the branch list when there is one, else
 * the shop's single address — so a single-location shop keeps working with the
 * fields it already filled in.
 */
export function puntosRecoger(t: TiendaInfo): PuntoRecoger[] {
  if (t.sucursales.length > 0) return t.sucursales;
  if (!t.direccion) return [];
  // "Juárez 1803" alone sends the maps link to any city: add the shop's.
  const direccion =
    t.ciudad && !t.direccion.toLowerCase().includes(t.ciudad.toLowerCase()) ? `${t.direccion}, ${t.ciudad}` : t.direccion;
  return [{ nombre: null, direccion, horario: t.horario }];
}

/**
 * The warranty text a ticket prints.
 *
 * The shop's own wording wins; otherwise it is built from the two fields the
 * storefront already shows, so a shop that never opens this setting still
 * hands the customer the terms it publishes.
 */
export function terminosGarantia(t: TiendaInfo): string | null {
  if (t.ticketTerminos) return t.ticketTerminos;
  if (t.garantiaDias == null) return null;
  const cond = t.garantiaCondicion ? `, ${t.garantiaCondicion}` : "";
  return `Garantía: ${t.garantiaDias} días por defecto de fábrica${cond}. Conserva este ticket, es el comprobante.`;
}

/** The ticket's header lines, or null to keep the brand's own name and tagline. */
export function encabezadoTicket(t: TiendaInfo): string[] | null {
  if (!t.ticketEncabezado) return null;
  const lineas = t.ticketEncabezado
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lineas.length ? lineas : null;
}
