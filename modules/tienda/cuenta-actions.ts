"use server";

import { randomBytes, randomInt } from "node:crypto";
import { cookies } from "next/headers";
import { MARCA } from "@/lib/marca";
import { insforgeAdmin } from "@/lib/insforge/admin";
import {
  COOKIE_LOGIN,
  COOKIE_SESION,
  DIAS_SESION,
  clienteDeSesion,
  clientesDeTelefono,
  hashToken,
  preciosDe,
  telefonoDeSesion,
  ultimos10,
  type ClienteCuenta,
} from "./cuenta";
import { textoEntrada } from "./entrada-wa";

const MINUTOS_CODIGO = 15;
const cookieBase = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/" };

export type Cuenta = { telefono: string; clientes: ClienteCuenta[] } | null;

/** Who is buying, if they logged in. Ruli only: Fiable has no accounts. */
export async function miCuenta(): Promise<Cuenta> {
  if (MARCA.id !== "ruli") return null;
  const telefono = await telefonoDeSesion();
  if (!telefono) return null;
  return { telefono, clientes: await clientesDeTelefono(telefono) };
}

/**
 * Starts a login: a short code the customer sends to our WhatsApp from their
 * own number. The browser keeps the login id in an httpOnly cookie, so only
 * this browser can claim the session once the webhook sees the message.
 */
export async function iniciarEntrada(
  telefono: string,
): Promise<{ ok: true; codigo: string; wa: string } | { ok: false; error: string }> {
  if (MARCA.id !== "ruli") return { ok: false, error: "No disponible" };
  const tel = ultimos10(telefono);
  if (tel.length !== 10) return { ok: false, error: "Escribe tu WhatsApp a 10 dígitos" };

  // Unique among live codes, so a message maps to exactly one login.
  const desde = new Date(Date.now() - MINUTOS_CODIGO * 60_000).toISOString();
  for (let intento = 0; intento < 5; intento++) {
    const codigo = String(randomInt(100000, 1000000));
    const { data: choque } = await insforgeAdmin.database
      .from("tienda_logins")
      .select("id")
      .eq("codigo", codigo)
      .is("verificado_at", null)
      .gte("created_at", desde)
      .limit(1);
    if (choque?.length) continue;
    const { data, error } = await insforgeAdmin.database
      .from("tienda_logins")
      .insert([{ telefono: tel, codigo }])
      .select("id")
      .single();
    if (error || !data) break;
    (await cookies()).set(COOKIE_LOGIN, (data as { id: string }).id, {
      ...cookieBase,
      maxAge: MINUTOS_CODIGO * 60,
    });
    const num = (process.env.STORE_WHATSAPP ?? "").replace(/\D/g, "");
    const wa = `https://wa.me/${num}?text=${encodeURIComponent(textoEntrada(codigo))}`;
    return { ok: true, codigo, wa };
  }
  return { ok: false, error: "No se pudo generar tu código. Intenta de nuevo." };
}

/**
 * Polled while the customer sends the code. Once the webhook verified it, opens
 * the session (once) and reports who they are.
 */
export async function revisarEntrada(): Promise<
  { estado: "esperando" } | { estado: "vencido" } | { estado: "listo"; cuenta: Cuenta }
> {
  const jar = await cookies();
  const id = jar.get(COOKIE_LOGIN)?.value;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return { estado: "vencido" };
  const { data } = await insforgeAdmin.database
    .from("tienda_logins")
    .select("telefono, created_at, verificado_at, usado_at")
    .eq("id", id)
    .maybeSingle();
  const l = data as
    | { telefono: string; created_at: string; verificado_at: string | null; usado_at: string | null }
    | null;
  if (!l || l.usado_at) return { estado: "vencido" };
  if (!l.verificado_at) {
    const vivo = Date.now() - new Date(l.created_at).getTime() < MINUTOS_CODIGO * 60_000;
    return vivo ? { estado: "esperando" } : { estado: "vencido" };
  }

  // Claim it: only the first poll after verification wins.
  const { data: tomado } = await insforgeAdmin.database
    .from("tienda_logins")
    .update({ usado_at: new Date().toISOString() })
    .eq("id", id)
    .is("usado_at", null)
    .select("id");
  if (!tomado?.length) return { estado: "vencido" };

  const token = randomBytes(32).toString("base64url");
  const expira = new Date(Date.now() + DIAS_SESION * 86_400_000);
  await insforgeAdmin.database
    .from("tienda_sesiones")
    .insert([{ token_hash: hashToken(token), telefono: l.telefono, expira: expira.toISOString() }]);
  jar.set(COOKIE_SESION, token, { ...cookieBase, expires: expira });
  jar.delete(COOKIE_LOGIN);
  return { estado: "listo", cuenta: { telefono: l.telefono, clientes: await clientesDeTelefono(l.telefono) } };
}

export async function salirCuenta(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(COOKIE_SESION)?.value;
  if (token) await insforgeAdmin.database.from("tienda_sesiones").delete().eq("token_hash", hashToken(token));
  jar.delete(COOKIE_SESION);
}

/** The logged-in customer's price per product, for the checkout's lines. */
export async function preciosCliente(
  customerId: string,
  lineas: { id: string; precio_cents: number }[],
): Promise<Record<string, number>> {
  const c = await clienteDeSesion(customerId).catch(() => null);
  return c ? preciosDe(c, lineas.slice(0, 300)) : {};
}
