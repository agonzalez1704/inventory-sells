import { notFound } from "next/navigation";
import { requirePagePermiso } from "@/lib/auth/profile";
import { MARCA } from "@/lib/marca";
import { misEntregas } from "@/modules/qr/actions";
import { Entregas } from "@/modules/qr/Entregas";

export default async function EntregasPage() {
  if (MARCA.id !== "ruli") notFound();
  await requirePagePermiso("repartir");
  return <Entregas entregas={await misEntregas()} />;
}
