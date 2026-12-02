import { redirect } from "next/navigation";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { requirePagePermiso } from "@/lib/auth/profile";
import { MARCA } from "@/lib/marca";
import { CargarLista } from "@/modules/catalogo/CargarLista";
import { reglasListas } from "@/modules/catalogo/lista-marca-actions";

export default async function CargarListaPage() {
  await requirePagePermiso("inventario_gestionar", "/catalogo");
  await requirePagePermiso("precios_gestionar", "/catalogo");
  if (MARCA.id !== "ruli") redirect("/catalogo");
  const [reglas, { data }] = await Promise.all([
    reglasListas(),
    insforgeAdmin.database
      .from("inventories")
      .select("id, name")
      .eq("solo_consulta", false)
      .eq("es_dropship", false)
      .order("created_at", { ascending: true }),
  ]);
  return <CargarLista reglas={reglas} inventarios={(data ?? []) as { id: string; name: string }[]} />;
}
