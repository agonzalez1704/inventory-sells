import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { MARCA } from "@/lib/marca";
import { cargarReglas } from "@/modules/precios/actions";
import { precioCliente } from "@/modules/precios/reglas";

// A store customer's session: the cookie carries a random token, the database
// keeps only its hash and the WhatsApp number it proved. Which customer they
// buy as is chosen per purchase — one number can belong to several workshops.

export const COOKIE_SESION = "ruli_cuenta";
export const COOKIE_LOGIN = "ruli_login";
export const DIAS_SESION = 30;

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const ultimos10 = (t: string) => t.replace(/\D/g, "").slice(-10);

/** What a number that is not an encargado is told when the account can't take a charge. */
export const SIN_DETALLE = "No se pudo cargar a la cuenta. Pide a un encargado o paga de contado.";

export type ClienteCuenta = {
  id: string;
  nombre: string;
  numero: number | null;
  email: string | null;
  descuento_pct: number;
  tipo: string;
  /** This number is an "encargado" of the customer: it sees the account
   *  (debt, statement, purchases). The rest can order, without amounts. */
  encargado: boolean;
  /** Null when this customer doesn't buy on credit. For a number that is not
   *  an encargado the amounts are withheld (limit null, debt 0). */
  credito: {
    limite_cents: number | null;
    deuda_cents: number;
    dias: number;
    bloqueo: string | null;
  } | null;
};

/** The verified number behind this browser, or null. */
export async function telefonoDeSesion(): Promise<string | null> {
  const token = (await cookies()).get(COOKIE_SESION)?.value;
  if (!token) return null;
  const { data } = await insforgeAdmin.database
    .from("tienda_sesiones")
    .select("telefono, expira")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  const s = data as { telefono: string; expira: string } | null;
  return s && new Date(s.expira) > new Date() ? s.telefono : null;
}

/** Every active customer that has this number, principal or extra. */
export async function clientesDeTelefono(telefono: string): Promise<ClienteCuenta[]> {
  const { data: hits } = await insforgeAdmin.database
    .from("customer_phones_all")
    .select("customer_id, encargado")
    .like("telefono_norm", `%${ultimos10(telefono)}`)
    .order("es_principal", { ascending: false })
    .limit(10);
  const filas = (hits ?? []) as { customer_id: string; encargado: boolean }[];
  const ids = [...new Set(filas.map((h) => h.customer_id))];
  const encargadoDe = new Set(filas.filter((h) => h.encargado).map((h) => h.customer_id));
  if (!ids.length) return [];

  const { data } = await insforgeAdmin.database
    .from("customers")
    .select("id, nombre, numero, email, descuento_pct, tipo, forma_pago, credito_dias, is_active, is_system")
    .in("id", ids);
  type Fila = {
    id: string;
    nombre: string;
    numero: number | null;
    email: string | null;
    descuento_pct: number;
    tipo: string;
    forma_pago: string | null;
    credito_dias: number | null;
    is_active: boolean;
    is_system: boolean;
  };
  const vivos = ((data ?? []) as Fila[]).filter((c) => c.is_active && !c.is_system);
  const orden = ids.flatMap((id) => vivos.filter((c) => c.id === id));

  return Promise.all(
    orden.map(async (c) => {
      let credito: ClienteCuenta["credito"] = null;
      if (c.forma_pago === "credito") {
        const { data: e } = await insforgeAdmin.database.rpc("credito_estado", { p_customer_id: c.id });
        const est = (Array.isArray(e) ? e[0] : e) as
          | { deuda_cents: number; limite_cents: number | null }
          | undefined;
        const { data: b } = await insforgeAdmin.database.rpc("credito_bloqueo", {
          p_customer_id: c.id,
          p_monto: 0,
        });
        const bloqueo = (b as string | null) ?? null;
        credito = encargadoDe.has(c.id)
          ? {
              limite_cents: est?.limite_cents != null ? Number(est.limite_cents) : null,
              deuda_cents: Number(est?.deuda_cents ?? 0),
              dias: c.credito_dias ?? (MARCA.id === "ruli" ? 1 : 15),
              bloqueo,
            }
          : // The reason names amounts and due dates: not for this number.
            { limite_cents: null, deuda_cents: 0, dias: c.credito_dias ?? (MARCA.id === "ruli" ? 1 : 15), bloqueo: bloqueo && SIN_DETALLE };
      }
      return {
        id: c.id,
        nombre: c.nombre,
        numero: c.numero,
        email: c.email,
        descuento_pct: Number(c.descuento_pct) || 0,
        tipo: c.tipo,
        encargado: encargadoDe.has(c.id),
        credito,
      };
    }),
  );
}

/** The session's customer with this id, or null when there's no id. Throws
 *  when the id isn't one of the customers this browser's number belongs to. */
export async function clienteDeSesion(customerId?: string | null): Promise<ClienteCuenta | null> {
  if (!customerId) return null;
  const telefono = await telefonoDeSesion();
  if (!telefono) throw new Error("Tu sesión venció. Vuelve a entrar con tu WhatsApp.");
  const c = (await clientesDeTelefono(telefono)).find((x) => x.id === customerId);
  if (!c) throw new Error("Esa cuenta no es de tu número.");
  return c;
}

/** This customer's price for each product, by the owner's rules. */
export async function preciosDe(
  c: ClienteCuenta,
  lineas: { id: string; precio_cents: number }[],
): Promise<Record<string, number>> {
  const reglas = await cargarReglas();
  return Object.fromEntries(lineas.map((l) => [l.id, precioCliente(l.precio_cents, l.id, c, reglas)]));
}
