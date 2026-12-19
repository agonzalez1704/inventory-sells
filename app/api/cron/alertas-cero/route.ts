import { NextResponse, connection } from "next/server";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { pushToUsers, usuariosConRol } from "@/lib/push";

type Alerta = {
  campo: "costo" | "precio" | "existencia";
  inventario: string;
  quien: string | null;
  archivo: string | null;
  productos: number;
  piezas: number;
  ejemplo: string;
};

const QUE = { costo: "sin costo", precio: "sin precio", existencia: "en 0 piezas" } as const;

// Costs, prices or stock that dropped to 0 since the last run go to every
// dueño. alertas_cero_tomar marks them as it hands them over, so each incident
// is told once.
export async function GET(req: Request) {
  await connection();
  const secreto = process.env.CRON_SECRET;
  if (secreto && req.headers.get("authorization") !== `Bearer ${secreto}`)
    return NextResponse.json({ error: "no autorizado" }, { status: 401 });

  const { data, error } = await insforgeAdmin.database.rpc("alertas_cero_tomar");
  if (error) {
    console.error("[cron/alertas-cero]", error);
    return NextResponse.json({ error: "no se pudo revisar" }, { status: 500 });
  }
  const alertas = (data ?? []) as Alerta[];
  if (!alertas.length) return NextResponse.json({ avisos: 0 });

  const duenos = await usuariosConRol(["dueno"]);
  const n = (v: number) => Number(v).toLocaleString("es-MX");
  await Promise.all(
    alertas.map((a) =>
      pushToUsers(duenos, {
        title: `⚠️ ${n(a.productos)} producto${Number(a.productos) === 1 ? "" : "s"} ${QUE[a.campo]} · ${a.inventario}`,
        body: [
          a.campo === "existencia" ? `Se quitaron ${n(a.piezas)} piezas` : `Ejemplo: ${a.ejemplo}`,
          a.archivo && `Archivo: ${a.archivo}`,
          a.quien && `Lo hizo: ${a.quien}`,
        ]
          .filter(Boolean)
          .join("\n"),
        url: "/inventario",
      }),
    ),
  );
  return NextResponse.json({ avisos: alertas.length });
}
