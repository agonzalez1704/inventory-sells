import "server-only";
import { createInsForgeServerClient } from "@/lib/insforge/server";
import { inventariosAjenos } from "@/modules/sucursales/guard";
import { inventariosSoloConsulta } from "./solo-consulta";

/** Which almacén sells first: oldest (the counter) first, with its name, and
 *  whether this user can sell from it. Same rule the POS applies. */
export type AlmacenesVenta = Record<string, { name: string; orden: number; vendible: boolean }>;

export async function almacenesVenta(userId: string): Promise<AlmacenesVenta> {
  const insforge = await createInsForgeServerClient();
  const [{ data }, ajenos, consulta] = await Promise.all([
    insforge.database.from("inventories").select("id, name").order("created_at", { ascending: true }),
    inventariosAjenos(userId),
    inventariosSoloConsulta(),
  ]);
  return Object.fromEntries(
    ((data ?? []) as { id: string; name: string }[]).map((i, orden) => [
      i.id,
      { name: i.name, orden, vendible: !ajenos.has(i.id) && !consulta.has(i.id) },
    ]),
  );
}
