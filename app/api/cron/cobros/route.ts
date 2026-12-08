import { NextResponse, connection } from "next/server";
import { MARCA } from "@/lib/marca";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { mxHoy, rangoUTC } from "@/lib/caja-range";
import { formatMXN } from "@/lib/money";
import { pushToUsers, usuariosConRol } from "@/lib/push";

// Ruli: every morning, cobros a repartidor reported before today that nobody
// confirmed yet go to the dueño and encargados — once per report.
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
    .select("id, por, monto_cents")
    .eq("estado", "reportado")
    .is("avisado_at", null)
    .lt("created_at", startISO)
    .limit(100);
  const filas = (data ?? []) as { id: string; por: string; monto_cents: number }[];
  if (!filas.length) return NextResponse.json({ avisados: 0 });

  // Mark first: a slow push must not alert twice on the next run.
  await db.from("cobro_reportes").update({ avisado_at: new Date().toISOString() }).in("id", filas.map((f) => f.id));
  const { data: profs } = await db.from("profiles").select("id, full_name").in("id", [...new Set(filas.map((f) => f.por))]);
  const nombre = new Map(((profs ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name ?? "Repartidor"]));
  const porRep = new Map<string, number>();
  for (const f of filas) porRep.set(f.por, (porRep.get(f.por) ?? 0) + f.monto_cents);
  const total = filas.reduce((a, f) => a + f.monto_cents, 0);

  await pushToUsers(await usuariosConRol(["dueno", "encargado"]), {
    title: `${filas.length} cobro${filas.length === 1 ? "" : "s"} sin confirmar · ${formatMXN(total)}`,
    body: [...porRep].map(([id, c]) => `${nombre.get(id) ?? "Repartidor"} ${formatMXN(c)}`).join(" · "),
    url: "/fiados",
  }).catch((e) => console.error("[cron/cobros]", e));
  return NextResponse.json({ avisados: filas.length });
}
