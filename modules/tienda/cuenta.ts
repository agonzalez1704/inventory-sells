import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { insforgeAdmin } from "@/lib/insforge/admin";

// A store customer's session: the cookie carries a random token, the database
// keeps only its hash and the WhatsApp number it proved. Which customer they
// buy as is chosen per purchase — one number can belong to several workshops.

export const COOKIE_SESION = "ruli_cuenta";
export const COOKIE_LOGIN = "ruli_login";
export const DIAS_SESION = 30;

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const ultimos10 = (t: string) => t.replace(/\D/g, "").slice(-10);

export type ClienteCuenta = {
  id: string;
  nombre: string;
  numero: number | null;
  email: string | null;
  descuento_pct: number;
  /** Null when this customer doesn't buy on credit. */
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
    .select("customer_id")
    .like("telefono_norm", `%${ultimos10(telefono)}`)
    .order("es_principal", { ascending: false })
    .limit(10);
  const ids = [...new Set(((hits ?? []) as { customer_id: string }[]).map((h) => h.customer_id))];
  if (!ids.length) return [];

  const { data } = await insforgeAdmin.database
    .from("customers")
    .select("id, nombre, numero, email, descuento_pct, forma_pago, credito_dias, is_active, is_system")
    .in("id", ids);
  type Fila = {
    id: string;
    nombre: string;
    numero: number | null;
    email: string | null;
    descuento_pct: number;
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
        credito = {
          limite_cents: est?.limite_cents != null ? Number(est.limite_cents) : null,
          deuda_cents: Number(est?.deuda_cents ?? 0),
          dias: c.credito_dias ?? 15,
          bloqueo: (b as string | null) ?? null,
        };
      }
      return {
        id: c.id,
        nombre: c.nombre,
        numero: c.numero,
        email: c.email,
        descuento_pct: Number(c.descuento_pct) || 0,
        credito,
      };
    }),
  );
}
