// Shared by server actions and client screens: no directive on purpose.

/** Directions to the customer: their saved pin first, else the address. */
export function rutaA(ubicacion: string | null | undefined, direccion: string | null | undefined): string | null {
  const u = (ubicacion ?? "").trim();
  if (/^https?:\/\//i.test(u)) return u;
  const coords = u.match(/^(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/);
  const destino = coords ? `${coords[1]},${coords[2]}` : (direccion ?? "").trim();
  return destino ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destino)}` : null;
}
