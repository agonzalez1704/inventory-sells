"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { mandarASurtir, marcarSurtida, tomarNotaOnline } from "./notas";
import { surtidoTexto, type SurtidoInfo } from "./info";

export type { SurtidoInfo };

/** A small pill for list rows. */
export function SurtidoPill({ s }: { s: SurtidoInfo }) {
  const t = surtidoTexto(s);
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
  if (!s.entrega && !s.surtido_estado && !s.sin_vendedor) return null;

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
