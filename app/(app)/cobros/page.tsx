import { notFound, redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { MARCA } from "@/lib/marca";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { getPermisos } from "@/lib/auth/profile";
import { CobrosView, type CobroFila } from "@/modules/cobros/CobrosView";

// Ruli: cobros the repartidor reported and nobody confirmed yet. Cash belongs
// to whoever runs the caja; transfers and card to whoever checks the bank.
export default async function CobrosPage() {
  if (MARCA.id !== "ruli") notFound();
  const { userId } = await auth();
  if (!userId) redirect("/");
  const perms = await getPermisos(userId);
  const admin = perms.has("admin_total");
  const caja = admin || perms.has("caja_cuadre");
  const banco = admin || perms.has("cobros_bancos");
  if (!caja && !banco) redirect("/");

  let q = insforgeAdmin.database
    .from("cobro_reportes")
    .select("id, sale_id, por, metodo, monto_cents, created_at, sales(customer_name, sold_by)")
    .eq("estado", "reportado")
    .order("created_at", { ascending: true })
    .limit(200);
  if (!banco) q = q.eq("metodo", "efectivo");
  else if (!caja) q = q.neq("metodo", "efectivo");
  const [{ data }, { data: profs }] = await Promise.all([q, insforgeAdmin.database.from("profiles").select("id, full_name")]);
  const nombre = new Map(((profs ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name ?? "—"]));
  const filas: CobroFila[] = (
    (data ?? []) as unknown as {
      id: string;
      sale_id: string;
      por: string;
      metodo: string;
      monto_cents: number;
      created_at: string;
      sales: { customer_name: string | null; sold_by: string | null } | null;
    }[]
  ).map((r) => ({
    id: r.id,
    saleId: r.sale_id,
    cliente: r.sales?.customer_name ?? "Mostrador",
    repartidor: nombre.get(r.por) ?? "Repartidor",
    vendedor: r.sales?.sold_by === "online" ? "En línea" : (nombre.get(r.sales?.sold_by ?? "") ?? "—"),
    metodo: r.metodo,
    monto_cents: r.monto_cents,
    at: r.created_at,
  }));

  const metodos = [...(caja ? (["efectivo"] as const) : []), ...(banco ? (["transferencia", "tarjeta"] as const) : [])];
  return <CobrosView filas={filas} metodos={metodos} />;
}
