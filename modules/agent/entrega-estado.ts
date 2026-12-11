import "server-only";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { minutosDesde, ultimaPosicion } from "@/modules/qr/posicion";

const TZ = "America/Mexico_City";
const hora = (iso: string) => new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: TZ });
const hoy = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ }) === new Date().toLocaleDateString("en-CA", { timeZone: TZ });

/** Past this, the last point is stale: the agent says "hace X min iba…", never "va llegando". */
const DATO_VIEJO_MIN = 3;

type Fila = {
  id: string;
  created_at: string;
  customer_name: string | null;
  entrega_direccion: string | null;
  surtido_estado: string | null;
  lista_reparto_at: string | null;
  repartidor_id: string | null;
  en_camino_at: string | null;
  entregada_at: string | null;
  entrega_recibio: string | null;
};

const COLS =
  "id, created_at, customer_name, entrega_direccion, surtido_estado, lista_reparto_at, repartidor_id, en_camino_at, entregada_at, entrega_recibio";

/**
 * The home deliveries of this WhatsApp number from the last week: the ones
 * still open, plus today's delivered. Matched by the customer's registered
 * phones or by who placed the order (pidio_telefono), on the last 10 digits.
 */
export async function estadoEntrega(telefono: string) {
  const last10 = telefono.replace(/\D/g, "").slice(-10);
  if (last10.length !== 10) return { entregas: [] };
  const desde = new Date(Date.now() - 7 * 86_400_000).toISOString();

  const { data: tels } = await insforgeAdmin.database
    .from("customer_phones_all")
    .select("customer_id")
    .like("telefono_norm", `%${last10}`)
    .limit(20);
  const ids = [...new Set(((tels ?? []) as { customer_id: string }[]).map((t) => t.customer_id))];

  const base = () =>
    insforgeAdmin.database
      .from("sales")
      .select(COLS)
      .eq("entrega", "domicilio")
      .neq("status", "void")
      .gte("created_at", desde)
      .order("created_at", { ascending: false })
      .limit(5);
  const [porCliente, porPedido] = await Promise.all([
    ids.length ? base().in("customer_id", ids) : Promise.resolve({ data: [] }),
    base().like("pidio_telefono", `%${last10}`),
  ]);
  const vistas = new Map<string, Fila>();
  for (const f of [...((porCliente.data ?? []) as Fila[]), ...((porPedido.data ?? []) as Fila[])]) vistas.set(f.id, f);
  const filas = [...vistas.values()]
    .filter((f) => !f.entregada_at || hoy(f.entregada_at))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 3);

  const entregas = await Promise.all(
    filas.map(async (f) => {
      const folio = f.id.replace(/-/g, "").slice(0, 8).toUpperCase();
      const comun = { folio, pedido_a_las: hora(f.created_at), direccion: f.entrega_direccion };
      if (f.entregada_at)
        return { ...comun, estado: "entregada", entregada_a_las: hora(f.entregada_at), recibio: f.entrega_recibio };
      if (!f.repartidor_id) {
        return {
          ...comun,
          estado: f.lista_reparto_at ? "lista_esperando_repartidor" : "preparando",
          nota: f.lista_reparto_at
            ? "Ya está empacada en mostrador; sale con el siguiente repartidor."
            : "Todavía la están preparando en la tienda.",
        };
      }
      const [perfil, pos, otras] = await Promise.all([
        insforgeAdmin.database.from("profiles").select("full_name").eq("id", f.repartidor_id).maybeSingle(),
        ultimaPosicion(f.repartidor_id),
        insforgeAdmin.database
          .from("sales")
          .select("id, en_camino_at")
          .eq("repartidor_id", f.repartidor_id)
          .is("entregada_at", null)
          .neq("status", "void")
          .neq("id", f.id),
      ]);
      const nombre = ((perfil.data as { full_name: string | null } | null)?.full_name ?? "").split(" ")[0] || "el repartidor";
      // Taken before this one and still open: likely delivered first.
      const antes = ((otras.data ?? []) as { en_camino_at: string | null }[]).filter(
        (o) => o.en_camino_at && f.en_camino_at && o.en_camino_at < f.en_camino_at,
      ).length;
      const haceMin = pos ? minutosDesde(pos.at) : null;
      return {
        ...comun,
        estado: "en_camino",
        repartidor: nombre,
        salio_a_las: f.en_camino_at ? hora(f.en_camino_at) : null,
        entregas_antes: antes,
        ubicacion_hace_min: haceMin,
        dato_viejo: haceMin == null || haceMin > DATO_VIEJO_MIN,
      };
    }),
  );
  return { entregas };
}
