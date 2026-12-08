"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { formatMXN } from "@/lib/money";
import { confirmarCobro, rechazarCobro, type MetodoCobro } from "@/modules/qr/actions";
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
        s.surtido_estado === "surtida"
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
      {s.cobro_reporte && <CobroReportado saleId={saleId} r={s.cobro_reporte} />}
      {estado && (
        <p className={cn("font-medium", s.surtido_estado === "surtida" ? "text-emerald-700 dark:text-emerald-400" : "text-amber-800 dark:text-amber-300")}>
          {estado}
          {s.surtido_estado === "surtida" && s.surtida_por_nombre ? ` · la marcó ${s.surtida_por_nombre}` : ""}
        </p>
      )}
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
      ) : null}
    </div>
  );
}

const hora = (iso: string) =>
  new Date(iso).toLocaleString("es-MX", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Mexico_City" });

/**
 * The repartidor says they collected. The note closes only when its seller, an
 * encargado or the dueño confirms the money arrived — with the method that
 * actually came — or says it didn't (the database checks who may).
 */
function CobroReportado({ saleId, r }: { saleId: string; r: NonNullable<SurtidoInfo["cobro_reporte"]> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [metodo, setMetodo] = useState<MetodoCobro>(r.metodo as MetodoCobro);
  function correr(fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) {
    start(async () => {
      const res = await fn();
      if (!res.ok) toast.error(res.error ?? "No se pudo");
      else toast.success(ok);
      router.refresh();
    });
  }
  return (
    <div key={saleId} className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
      <p className="font-semibold text-amber-900 dark:text-amber-200">
        Cobro reportado · {r.por ?? "repartidor"} · {r.metodo} {formatMXN(r.monto_cents)}
      </p>
      <p className="text-xs text-amber-800 dark:text-amber-300">{hora(r.at)} · la nota sigue pendiente hasta que alguien confirme que recibió el dinero.</p>
      <div className="flex gap-2">
        {(
          [
            ["efectivo", "Efectivo"],
            ["transferencia", "Transferencia"],
            ["tarjeta", "Tarjeta"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setMetodo(k)}
            className={cn(
              "h-8 flex-1 cursor-pointer rounded-lg border bg-background text-xs font-medium",
              metodo === k ? "border-foreground" : "border-border text-muted-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <Button className="h-10 w-full" disabled={pending} onClick={() => correr(() => confirmarCobro(r.id, metodo), "Cobro confirmado")}>
        Confirmar recibido
      </Button>
      <button
        type="button"
        disabled={pending}
        onClick={() => correr(() => rechazarCobro(r.id), "Se avisó al repartidor y al dueño")}
        className="w-full cursor-pointer text-center text-sm text-amber-900 underline-offset-2 hover:underline dark:text-amber-200"
      >
        No lo recibí
      </button>
    </div>
  );
}
