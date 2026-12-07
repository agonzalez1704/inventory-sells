import { requirePagePermiso } from "@/lib/auth/profile";
import { MARCA } from "@/lib/marca";
import { faltantesPorProveedor, pedidosEnCamino, proveedoresParaSurtir } from "@/modules/surtido/actions";
import { listaDemanda } from "@/modules/demanda/actions";
import { SurtidoView } from "@/modules/surtido/SurtidoView";
import { notasPorSurtir } from "@/modules/surtido/notas";

export default async function SurtidoPage({ searchParams }: { searchParams: Promise<{ nota?: string }> }) {
  const yo = await requirePagePermiso("surtir", "/inventario");
  const { nota } = await searchParams;
  const [grupos, enCamino, proveedores, demanda, notas] = await Promise.all([
    faltantesPorProveedor(),
    pedidosEnCamino(),
    proveedoresParaSurtir(),
    listaDemanda(30),
    // The surtido columns exist only in Ruli's database.
    MARCA.id === "ruli" ? notasPorSurtir() : Promise.resolve(undefined),
  ]);
  return (
    <SurtidoView
      grupos={grupos}
      enCamino={enCamino}
      proveedores={proveedores}
      negocio={MARCA.nombre}
      demanda={demanda}
      notas={notas}
      yo={yo}
      abrirNota={nota ?? null}
    />
  );
}
