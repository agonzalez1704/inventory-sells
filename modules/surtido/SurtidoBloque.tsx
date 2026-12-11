"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { formatMXN } from "@/lib/money";
import { dondeVa, marcarListaReparto } from "@/modules/qr/actions";
import { mandarASurtir, marcarSurtida, tomarNotaOnline } from "./notas";
import { surtidoTexto, type SurtidoInfo } from "./info";

export type { SurtidoInfo };

/** A small pill for list rows. */
export function SurtidoPill({ s }: { s: SurtidoInfo }) {
  const t = s.cobro_reporte ? `Cobro reportado · ${formatMXN(s.cobro_reporte.monto_cents)}` : surtidoTexto(s);
  if (!t) return null;
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-[11px] font-semibold",
        s.repartidor || s.lista_reparto_at || (s.surtido_estado === "surtida" && s.entrega !== "domicilio")
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300"
          : "bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200",
      )}
    >
      {t}
    </span>
  );
}

/**
 * The panel block: delivery, picking state, and the one thing the seller can
 * do next — take an online order, send it to picking, or mark it surtida
 * themselves (they fetched the pieces).
 */
export function SurtidoBloque({ saleId, s }: { saleId: string; s: SurtidoInfo }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!s.entrega && !s.surtido_estado && !s.sin_vendedor && !s.cobro_reporte) return null;

  function correr(fn: (id: string) => Promise<{ ok: boolean; error?: string }>, ok: string) {
    start(async () => {
      const r = await fn(saleId);
      if (!r.ok) toast.error(r.error ?? "No se pudo");
      else toast.success(ok);
      router.refresh();
    });
  }

  const estado = surtidoTexto(s);
  return (
    <div className="space-y-2 rounded-2xl border border-border p-4 text-sm">
      {s.entrega && (
        <p>
          <span className="font-semibold">
            {s.entrega === "domicilio" ? `Envío a domicilio${s.entrega_ruta === "expres" ? " · exprés" : " · ruta"}` : "Presencial"}
          </span>
          <span className="text-muted-foreground">
            {s.entrega === "domicilio"
              ? ` · ${s.entrega_direccion ?? ""}${s.entrega_recibe ? ` · Recibe: ${s.entrega_recibe}` : ""}`
              : " · espera en mostrador"}
          </span>
        </p>
      )}
      {s.entrega === "domicilio" && s.cobro_al_entregar && (
        <p className="font-medium text-amber-800 dark:text-amber-300">Cobra el repartidor al entregar</p>
      )}
      {s.cobro_reporte && <CobroReportado r={s.cobro_reporte} />}
      {estado && (
        <p className={cn("font-medium", s.repartidor || s.lista_reparto_at || (s.surtido_estado === "surtida" && s.entrega !== "domicilio") ? "text-emerald-700 dark:text-emerald-400" : "text-amber-800 dark:text-amber-300")}>
          {estado}
          {s.surtido_estado === "surtida" && !s.lista_reparto_at && !s.repartidor && s.surtida_por_nombre ? ` · la surtió ${s.surtida_por_nombre}` : ""}
        </p>
      )}
      {s.repartidor && !s.entregada_at && <DondeVaBoton saleId={saleId} />}
      {s.sin_vendedor ? (
        <Button className="h-10 w-full" disabled={pending} onClick={() => correr(tomarNotaOnline, "Es tuya")}>
          Tomar venta
        </Button>
      ) : s.canal === "online" && s.mia && !s.surtido_estado ? (
        <Button className="h-10 w-full" disabled={pending} onClick={() => correr(mandarASurtir, "Se avisó a los surtidores")}>
          Mandar a surtir
        </Button>
      ) : s.surtido_estado === "por_tomar" || s.surtido_estado === "surtiendo" ? (
        <Button variant="secondary" className="h-10 w-full" disabled={pending} onClick={() => correr(marcarSurtida, "Marcada como surtida")}>
          Marcar surtida
        </Button>
      ) : s.entrega === "domicilio" && !s.repartidor && !s.lista_reparto_at && !s.entregada_at && !s.sin_vendedor ? (
        <Button className="h-10 w-full" disabled={pending} onClick={() => correr((id) => marcarListaReparto(id), "Lista: se avisó a los repartidores")}>
          Lista para recoger
        </Button>
      ) : s.entrega === "domicilio" && !s.repartidor && !s.entregada_at && s.lista_reparto_at ? (
        <button
          type="button"
          disabled={pending}
          onClick={() => correr((id) => marcarListaReparto(id, false), "Ya no está lista")}
          className="w-full cursor-pointer text-center text-sm text-muted-foreground underline-offset-2 hover:underline"
        >
          Todavía no está lista
        </button>
      ) : null}
    </div>
  );
}

const hora = (iso: string) =>
  new Date(iso).toLocaleString("es-MX", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Mexico_City" });

/** The repartidor says they collected; caja (cash) or the bank check closes it. */
function CobroReportado({ r }: { r: NonNullable<SurtidoInfo["cobro_reporte"]> }) {
  return (
    <div className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
      <p className="font-semibold text-amber-900 dark:text-amber-200">
        Cobro reportado · {r.por ?? "repartidor"} · {r.metodo} {formatMXN(r.monto_cents)}
      </p>
      <p className="text-xs text-amber-800 dark:text-amber-300">
        {hora(r.at)} · {r.metodo === "efectivo" ? "falta que caja reciba el efectivo" : "falta que lo confirmen en el banco"}.{" "}
        <Link href="/cobros" className="font-medium underline underline-offset-2">
          Cobros
        </Link>
      </p>
    </div>
  );
}

/** Opens the repartidor's last point on a map; says how old it is. */
function DondeVaBoton({ saleId }: { saleId: string }) {
  const [pending, start] = useTransition();
  const [aviso, setAviso] = useState<string | null>(null);
  function ver() {
    // Opened now, inside the click, so the popup blocker lets it through.
    const w = window.open("", "_blank");
    start(async () => {
      const r = await dondeVa(saleId);
      if (!r.ok || !r.data) {
        w?.close();
        setAviso(r.ok ? "Todavía no hay ubicación: el repartidor necesita tener abierta Mis entregas." : r.error);
        return;
      }
      setAviso(r.data.hace_min > 3 ? `Dato de hace ${r.data.hace_min} min: puede tener la app cerrada.` : null);
      if (w) w.location.href = r.data.mapa;
      else window.location.href = r.data.mapa;
    });
  }
  return (
    <div className="space-y-1">
      <Button variant="secondary" className="h-10 w-full" disabled={pending} onClick={ver}>
        {pending ? "Buscando…" : "Ver dónde va"}
      </Button>
      {aviso && <p className="text-xs text-muted-foreground">{aviso}</p>}
    </div>
  );
}
