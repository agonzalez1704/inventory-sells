import { NextResponse, connection } from "next/server";
import { MARCA } from "@/lib/marca";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { mxHoy, rangoUTC } from "@/lib/caja-range";
import { formatMXN } from "@/lib/money";
import { pushToUsers, usuariosConPermiso, usuariosConRol } from "@/lib/push";

// Ruli: every morning, cobros a repartidor reported before today that nobody
// confirmed yet go to the dueños and whoever checks the bank — once per report.
// Transfers and card first: that list is what gets checked against the bank.
export async function GET(req: Request) {
  await connection();
  const secreto = process.env.CRON_SECRET;
  if (secreto && req.headers.get("authorization") !== `Bearer ${secreto}`)
    return NextResponse.json({ error: "no autorizado" }, { status: 401 });
  if (MARCA.id !== "ruli") return NextResponse.json({ avisados: 0 });

  const db = insforgeAdmin.database;
  const { startISO } = rangoUTC(mxHoy(), mxHoy());
  const { data } = await db
    .from("cobro_reportes")
    .select("id, metodo, monto_cents")
    .eq("estado", "reportado")
    .is("avisado_at", null)
    .lt("created_at", startISO)
    .limit(100);
  const filas = (data ?? []) as { id: string; metodo: string; monto_cents: number }[];
  if (!filas.length) return NextResponse.json({ avisados: 0 });

  // Mark first: a slow push must not alert twice on the next run.
  await db.from("cobro_reportes").update({ avisado_at: new Date().toISOString() }).in("id", filas.map((f) => f.id));
  const total = filas.reduce((a, f) => a + f.monto_cents, 0);
  const linea = (metodo: string, label: string) => {
    const g = filas.filter((f) => f.metodo === metodo);
    return g.length ? `${label}: ${g.length} · ${formatMXN(g.reduce((a, f) => a + f.monto_cents, 0))}` : null;
  };
  const para = [...new Set([...(await usuariosConRol(["dueno"])), ...(await usuariosConPermiso("cobros_bancos"))])];

  await pushToUsers(para, {
    title: `${filas.length} cobro${filas.length === 1 ? "" : "s"} sin confirmar · ${formatMXN(total)}`,
    body: [linea("transferencia", "Transferencia"), linea("tarjeta", "Tarjeta"), linea("efectivo", "Efectivo")].filter(Boolean).join("\n"),
    url: "/cobros",
  }).catch((e) => console.error("[cron/cobros]", e));
  return NextResponse.json({ avisados: filas.length });
}
