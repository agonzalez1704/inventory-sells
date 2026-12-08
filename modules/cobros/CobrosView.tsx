"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { HandCoins } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatMXN } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { confirmarCobro, rechazarCobro, type MetodoCobro } from "@/modules/qr/actions";

export type CobroFila = {
  id: string;
  saleId: string;
  cliente: string;
  repartidor: string;
  vendedor: string;
  metodo: string;
  monto_cents: number;
  at: string;
};

const LABEL: Record<MetodoCobro, string> = { efectivo: "Efectivo", transferencia: "Transferencia", tarjeta: "Tarjeta" };

const cuando = (iso: string) =>
  new Date(iso).toLocaleString("es-MX", { weekday: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Mexico_City" });

export function CobrosView({ filas, metodos }: { filas: CobroFila[]; metodos: readonly MetodoCobro[] }) {
  const soloCaja = metodos.length === 1;
  return (
    <section className="mx-auto max-w-2xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Cobros por confirmar</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {soloCaja
            ? "Efectivo que cobró el repartidor. Confírmalo cuando te lo entregue."
            : metodos.includes("efectivo")
              ? "Efectivo: cuando lo entregan en caja. Transferencia y tarjeta: cuando aparece en el banco."
              : "Transferencias y tarjeta que reportó el repartidor. Confírmalas cuando aparezcan en el estado de cuenta."}
        </p>
      </div>
      {filas.length === 0 ? (
        <EmptyState icon={HandCoins} title="Nada por confirmar" description="Cuando el repartidor reporte un cobro, aparece aquí." />
      ) : (
        filas.map((f) => <Tarjeta key={f.id} f={f} metodos={metodos} />)
      )}
    </section>
  );
}

function Tarjeta({ f, metodos }: { f: CobroFila; metodos: readonly MetodoCobro[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [metodo, setMetodo] = useState<MetodoCobro>(f.metodo as MetodoCobro);
  function correr(fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) {
    start(async () => {
      const res = await fn();
      if (!res.ok) toast.error(res.error ?? "No se pudo");
      else toast.success(ok);
      router.refresh();
    });
  }
  return (
    <div className="space-y-3 rounded-2xl border border-border p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold">{f.cliente}</p>
          <p className="text-sm text-muted-foreground">
            {f.repartidor} · {cuando(f.at)} · vendió {f.vendedor}
          </p>
        </div>
        <div className="text-right">
          <p className="text-lg font-semibold tabular-nums">{formatMXN(f.monto_cents)}</p>
          <p className="text-xs text-muted-foreground">reportó {f.metodo}</p>
        </div>
      </div>
      {metodos.length > 1 && (
        <div className="flex gap-2">
          {metodos.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setMetodo(k)}
              className={cn(
                "h-8 flex-1 cursor-pointer rounded-lg border bg-background text-xs font-medium",
                metodo === k ? "border-foreground" : "border-border text-muted-foreground",
              )}
            >
              {LABEL[k]}
            </button>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Button className="h-10 flex-1" disabled={pending || !metodos.includes(metodo)} onClick={() => correr(() => confirmarCobro(f.id, metodo), "Cobro confirmado")}>
          Confirmar {LABEL[metodo]?.toLowerCase()} recibido
        </Button>
        <Button
          variant="secondary"
          className="h-10"
          disabled={pending}
          onClick={() => correr(() => rechazarCobro(f.id), "Se avisó al repartidor y al dueño")}
        >
          No lo recibí
        </Button>
      </div>
    </div>
  );
}
