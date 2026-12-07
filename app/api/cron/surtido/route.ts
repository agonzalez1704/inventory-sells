import { NextResponse, connection } from "next/server";
import { MARCA } from "@/lib/marca";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { notifySinSurtidor } from "@/lib/push";

// Ruli: a note or delivery nobody took in 10 minutes goes back to the seller
// who rang it up. Once per wait: soltarla restarts the clock.
const MINUTOS = 10;

export async function GET(req: Request) {
  await connection();
  const secreto = process.env.CRON_SECRET;
  if (secreto && req.headers.get("authorization") !== `Bearer ${secreto}`)
    return NextResponse.json({ error: "no autorizado" }, { status: 401 });
  if (MARCA.id !== "ruli") return NextResponse.json({ avisadas: 0 });

  const db = insforgeAdmin.database;
  const limite = new Date(Date.now() - MINUTOS * 60_000).toISOString();
  const { data } = await db
    .from("sales")
    .select("id, surtido_desde")
    .eq("surtido_estado", "por_tomar")
    .is("surtido_avisado_at", null)
    .lt("surtido_desde", limite)
    .neq("status", "void")
    .limit(50);
  const filas = (data ?? []) as { id: string; surtido_desde: string }[];
  for (const f of filas) {
    // Mark first: a slow push must not alert twice on the next run.
    await db.from("sales").update({ surtido_avisado_at: new Date().toISOString() }).eq("id", f.id).is("surtido_avisado_at", null);
    const min = Math.round((Date.now() - new Date(f.surtido_desde).getTime()) / 60_000);
    await notifySinSurtidor(f.id, min).catch((e) => console.error("[cron/surtido]", e));
  }
  return NextResponse.json({ avisadas: filas.length });
}
