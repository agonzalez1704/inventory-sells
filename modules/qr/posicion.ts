import "server-only";
import { insforgeAdmin } from "@/lib/insforge/admin";

/** The repartidor's last point (reparto_posiciones keeps 24 h). */
export type Posicion = { lat: number; lng: number; precision_m: number | null; at: string };

export async function ultimaPosicion(repartidorId: string): Promise<Posicion | null> {
  const { data } = await insforgeAdmin.database
    .from("reparto_posiciones")
    .select("lat, lng, precision_m, at")
    .eq("repartidor_id", repartidorId)
    .order("at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const p = data as { lat: number; lng: number; precision_m: number | null; at: string } | null;
  return p ? { lat: Number(p.lat), lng: Number(p.lng), precision_m: p.precision_m, at: p.at } : null;
}

export const minutosDesde = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));

/** A pin anyone can open, no API key. */
export const mapaDe = (p: { lat: number; lng: number }) =>
  `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
