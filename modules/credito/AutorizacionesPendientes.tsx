"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatMXN } from "@/lib/money";
import { resolverAutorizacion } from "./actions";

type Pendiente = {
  id: string;
  cliente: string;
  numero: number | null;
  vendedor: string | null;
  monto_cents: number;
  deuda_cents: number | null;
  limite_cents: number | null;
  motivo: string | null;
  created_at: string;
};

const INTERVALO_MS = 4_000;

// Dueños and encargados, on any screen: a seller's credit note over the limit
// shows up here within seconds (push notifications are the backup when the app
// is closed). The first one to answer wins; the others' card disappears.
export function AutorizacionesPendientes() {
  const [lista, setLista] = useState<Pendiente[]>([]);
  const [resueltas, setResueltas] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();

  useEffect(() => {
    let vivo = true;
    async function leer() {
      if (document.hidden) return;
      try {
        const r = await fetch("/api/credito/autorizaciones", { cache: "no-store" });
        if (r.ok && vivo) setLista((await r.json()) as Pendiente[]);
      } catch {
        // offline: try again next tick
      }
    }
    void leer();
    const t = setInterval(leer, INTERVALO_MS);
    document.addEventListener("visibilitychange", leer);
    return () => {
      vivo = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", leer);
    };
  }, []);

  const visibles = lista.filter((a) => !resueltas.has(a.id));
  if (visibles.length === 0) return null;

  function resolver(id: string, aceptar: boolean) {
    start(async () => {
      const r = await resolverAutorizacion(id, aceptar);
      setResueltas((s) => new Set(s).add(id));
      if (!r.ok) toast.error(r.error);
      else toast.success(aceptar ? "Crédito autorizado" : "Crédito rechazado");
    });
  }

  return (
    <div className="fixed right-4 bottom-4 z-50 flex w-[22rem] max-w-[calc(100vw-2rem)] flex-col gap-2">
      {visibles.map((a) => (
        <div key={a.id} role="alertdialog" aria-label={`Autorizar crédito a ${a.cliente}`}
          className="rounded-xl border border-amber-300 bg-background p-3 shadow-lg dark:border-amber-700">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-300">Autorizar crédito</p>
          <p className="font-semibold">
            {a.numero != null && <span className="text-muted-foreground">#{a.numero} </span>}
            {a.cliente}
          </p>
          <p className="mt-1 text-sm">
            {a.vendedor || "Un vendedor"} quiere fiar <b>{formatMXN(a.monto_cents)}</b>
          </p>
          <p className="text-xs text-muted-foreground">
            Debe {formatMXN(a.deuda_cents ?? 0)}
            {a.limite_cents != null && ` · límite ${formatMXN(a.limite_cents)}`}
          </p>
          {a.motivo && <p className="mt-1 text-xs text-red-700 dark:text-red-300">{a.motivo}</p>}
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => resolver(a.id, false)} disabled={pending}>Rechazar</Button>
            <Button onClick={() => resolver(a.id, true)} disabled={pending}>Autorizar</Button>
          </div>
        </div>
      ))}
    </div>
  );
}
