"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { deshacerAsignacion, escanearVenta, type Escaneo as Resultado } from "./actions";
import { EsTuya } from "./EsTuya";

const caja = "rounded-2xl border p-4";

/**
 * Staff scanning a ticket's QR. The scan itself happens here, once, after the
 * page opened — never while rendering — and the database decides by role what
 * it means.
 */
export function Escaneo({ token, credito }: { token: string; credito: boolean }) {
  const [res, setRes] = useState<Resultado | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deshecha, setDeshecha] = useState(false);
  const [pending, start] = useTransition();
  const hecho = useRef(false);

  function escanear(forzar = false) {
    start(async () => {
      const r = await escanearVenta(token, forzar);
      if (r.ok) setRes(r.data);
      else setError(r.error);
    });
  }

  useEffect(() => {
    if (hecho.current) return;
    hecho.current = true;
    escanear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function deshacer() {
    if (!res?.asignacion) return;
    start(async () => {
      const r = await deshacerAsignacion(res.asignacion!);
      if (r.ok) setDeshecha(true);
      else toast.error(r.error);
    });
  }

  const venta = res ? (credito ? `/fiados?fiado=${res.sale_id}` : `/ventas?venta=${res.sale_id}`) : "#";
  if (error) return <div className={cn(caja, "border-red-200 bg-red-50 text-sm text-red-800")}>{error}</div>;
  if (!res) return <div className={cn(caja, "border-border text-sm text-muted-foreground")}>Leyendo el ticket…</div>;
  if (deshecha) return <div className={cn(caja, "border-border text-sm")}>Listo, se deshizo.</div>;

  const ok = (titulo: string, texto: string, extra?: React.ReactNode) => (
    <div className={cn(caja, "border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/30")}>
      <p className="text-lg font-semibold text-emerald-900 dark:text-emerald-200">{titulo}</p>
      <p className="mt-1 text-sm text-emerald-900/80 dark:text-emerald-200/80">{texto}</p>
      {extra && <div className="mt-3 flex flex-wrap gap-2">{extra}</div>}
    </div>
  );
  const aviso = (titulo: string, texto: string, extra?: React.ReactNode) => (
    <div className={cn(caja, "border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30")}>
      <p className="text-lg font-semibold text-amber-900 dark:text-amber-200">{titulo}</p>
      <p className="mt-1 text-sm text-amber-900/80 dark:text-amber-200/80">{texto}</p>
      {extra && <div className="mt-3 flex flex-wrap gap-2">{extra}</div>}
    </div>
  );
  const btnDeshacer = res.asignacion ? (
    <Button variant="secondary" className="h-10" disabled={pending} onClick={deshacer}>
      Deshacer
    </Button>
  ) : null;
  const verVenta = (
    <Link href={venta} className="inline-flex h-10 items-center rounded-lg border border-border bg-background px-4 text-sm font-medium">
      Ver venta completa
    </Link>
  );

  switch (res.r) {
    case "asignada":
      return ok("Ahora es tuya", "Quedó a tu nombre al escanear. Cuenta como venta tuya en reportes y corte.", <>{verVenta}{btnDeshacer}</>);
    case "ya_tuya":
      return ok(
        "Ya es tuya",
        res.repartidor ? "Esta entrega ya está a tu nombre." : "Esta venta ya está a tu nombre.",
        res.repartidor ? (
          <Link href="/entregas" className="inline-flex h-10 items-center rounded-lg bg-foreground px-4 text-sm font-medium text-background">
            Ver mis entregas
          </Link>
        ) : (
          verVenta
        ),
      );
    case "de_otro":
      return aviso(
        `La tiene ${res.quien ?? "otro vendedor"}`,
        `No se cambia sola. Un toque para pasarla a ti; a ${res.quien ?? "quien la tiene"} le llega aviso y la venta deja de contar para él.`,
        <Button className="h-10" disabled={pending} onClick={() => escanear(true)}>
          Pasarla a mí
        </Button>,
      );
    case "tomada":
      return ok("La tomaste para surtir", "Ya aparece como tuya en Por surtir.", (
        <Link href={`/surtido?nota=${res.sale_id}`} className="inline-flex h-10 items-center rounded-lg bg-foreground px-4 text-sm font-medium text-background">
          Ver piezas
        </Link>
      ));
    case "surtido":
      return aviso("No está por surtir", res.quien ? `La tomó ${res.quien}.` : "Ya se surtió o no lleva surtido.");
    case "no_domicilio":
      return aviso("Esta se entrega en mostrador", "No se te asigna ni se avisa al cliente.");
    case "no_lista":
      return aviso(
        "Aún no está lista",
        res.estado === "por_marcar"
          ? `Ya está surtida. Falta que ${res.quien ?? "el vendedor"} la marque lista para recoger; te llega aviso cuando pase.`
          : res.quien
            ? `La está surtiendo ${res.quien}. Te llega aviso cuando esté lista para recoger.`
            : "Falta que la surtan. Te llega aviso cuando esté lista para recoger.",
      );
    case "en_camino":
      if (res.destino)
        return <EsTuya destino={res.destino} wa={!!res.wa} puedeDeshacer={!!res.asignacion} deshaciendo={pending} onDeshacer={deshacer} />;
      return ok(
        "Te la llevas tú",
        res.wa ? "Al vendedor le llegó aviso y al cliente un WhatsApp: su refacción va en camino." : "Al vendedor le llegó aviso. El WhatsApp al cliente no salió: avísale por teléfono.",
        <>
          <Link href="/entregas" className="inline-flex h-10 items-center rounded-lg bg-foreground px-4 text-sm font-medium text-background">
            Ver mis entregas
          </Link>
          {btnDeshacer}
        </>,
      );
    case "de_otro_repartidor":
      return aviso(`La lleva ${res.quien ?? "otro repartidor"}`, "Ya salió con otro repartidor.");
    case "entregada":
      return ok("Ya se entregó", "Esta entrega está cerrada.");
    default:
      return <div className={cn(caja, "border-border")}>{verVenta}</div>;
  }
}
