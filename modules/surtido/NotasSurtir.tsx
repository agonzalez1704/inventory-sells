"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, Check, ClipboardList, MapPin, Store } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { marcarSurtida, soltarNota, tomarNota, type NotaPorSurtir } from "./notas";

const TZ = "America/Mexico_City";
const hora = (iso: string) => new Intl.DateTimeFormat("es-MX", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
const hace = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return m < 60 ? `hace ${m} min` : `hace ${Math.round(m / 60)} h`;
};
const PILL = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium";

/**
 * The surtidores' tray: every credit note and delivery waiting for one, first
 * to take it owns it. Refreshes itself, so a note someone else took stops
 * looking free.
 */
export function NotasSurtir({ notas, yo, abrir }: { notas: NotaPorSurtir[]; yo: string; abrir: string | null }) {
  const router = useRouter();
  const [abierta, setAbierta] = useState<string | null>(abrir);
  const nota = notas.find((n) => n.id === abierta) ?? null;

  useEffect(() => {
    const t = setInterval(() => router.refresh(), 30_000);
    return () => clearInterval(t);
  }, [router]);

  if (nota) return <Detalle n={nota} yo={yo} onVolver={() => setAbierta(null)} />;
  if (notas.length === 0)
    return <EmptyState icon={ClipboardList} title="Nada por surtir" description="Cuando se levante una nota de crédito o un envío, aparece aquí." />;

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-background">
      {notas.map((n) => (
        <Fila key={n.id} n={n} yo={yo} onAbrir={() => setAbierta(n.id)} />
      ))}
    </div>
  );
}

function Entrega({ n }: { n: NotaPorSurtir }) {
  return n.entrega === "domicilio" ? (
    <span className={cn(PILL, "bg-sky-50 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300")}>
      <MapPin className="mr-1 h-3 w-3" />
      Envío{n.ruta === "expres" ? " exprés" : " · ruta"}
    </span>
  ) : (
    <span className={cn(PILL, "bg-muted text-muted-foreground")}>
      <Store className="mr-1 h-3 w-3" />
      Presencial
    </span>
  );
}

function Fila({ n, yo, onAbrir }: { n: NotaPorSurtir; yo: string; onAbrir: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const mia = n.estado === "surtiendo" && n.surtidorId === yo;
  const ajena = n.estado === "surtiendo" && !mia;
  const piezas = n.piezas.reduce((s, p) => s + p.qty, 0);

  function tomar() {
    start(async () => {
      const r = await tomarNota(n.id);
      if (!r.ok) {
        toast.error(r.error);
        router.refresh();
        return;
      }
      router.refresh();
      onAbrir();
    });
  }

  return (
    <div className={cn("flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 last:border-b-0", ajena && "opacity-60")}>
      <button type="button" onClick={onAbrir} className="min-w-0 flex-1 cursor-pointer text-left">
        <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold">
          {n.cliente}
          {n.tipo === "venta" && <span className={cn(PILL, "bg-muted text-muted-foreground")}>Venta</span>}
          {n.estado === "por_tomar" && <span className={cn(PILL, "bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200")}>Nueva · {hace(n.desde)}</span>}
          {mia && <span className={cn(PILL, "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200")}>Tuya</span>}
          {ajena && <span className={cn(PILL, "bg-muted text-muted-foreground")}>La tomó {n.surtidor ?? "otro"}</span>}
        </p>
        <p className="mt-0.5 truncate text-sm text-muted-foreground">
          {n.piezas.map((p) => `${p.nombre} ×${p.qty}`).join(" · ")}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Entrega n={n} />
          <span>
            {piezas} {piezas === 1 ? "pieza" : "piezas"}
            {n.vendedor ? ` · levantó ${n.vendedor}` : ""}
          </span>
        </div>
      </button>
      {n.estado === "por_tomar" ? (
        <Button onClick={tomar} disabled={pending} className="h-10">
          Tomarla
        </Button>
      ) : mia ? (
        <Button variant="secondary" onClick={onAbrir} className="h-10">
          Seguir surtiendo
        </Button>
      ) : null}
    </div>
  );
}

function Detalle({ n, yo, onVolver }: { n: NotaPorSurtir; yo: string; onVolver: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [listas, setListas] = useState<Set<number>>(new Set());
  const mia = n.estado === "surtiendo" && n.surtidorId === yo;
  const faltan = n.piezas.length - listas.size;
  const regresaA = n.vendedor ?? "quien la levantó";

  function correr(fn: () => Promise<{ ok: boolean; error?: string }>, ok: string, volver = true) {
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        toast.error(r.error ?? "No se pudo");
        router.refresh();
        return;
      }
      toast.success(ok);
      router.refresh();
      if (volver) onVolver();
    });
  }

  return (
    <div className="space-y-4">
      <button type="button" onClick={onVolver} className="inline-flex cursor-pointer items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" />
        Por surtir
      </button>
      <div className="rounded-2xl border border-border bg-background p-4">
        <p className="text-lg font-semibold">{n.cliente}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {mia && n.tomadoAt ? `La tomaste a las ${hora(n.tomadoAt)}` : n.estado === "por_tomar" ? `Sin tomar · ${hace(n.desde)}` : `La tomó ${n.surtidor ?? "otro"}`}
          {n.vendedor ? ` · levantó ${n.vendedor}` : ""}
          {n.pidio ? ` · pidió ${n.pidio}` : ""}
        </p>
        <div className="mt-3 rounded-xl bg-muted/50 p-3 text-sm">
          <Entrega n={n} />
          {n.entrega === "domicilio" ? (
            <p className="mt-1.5">
              {n.direccion}
              {n.recibe ? <span className="text-muted-foreground"> · Recibe: {n.recibe}</span> : null}
            </p>
          ) : (
            <p className="mt-1.5 text-muted-foreground">Espera en mostrador.</p>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-border bg-background">
        <p className="border-b border-border px-4 py-2 text-xs font-medium text-muted-foreground">Piezas</p>
        {n.piezas.map((p, i) => {
          const lista = listas.has(i);
          return (
            <button
              key={i}
              type="button"
              disabled={!mia}
              onClick={() =>
                setListas((s) => {
                  const t = new Set(s);
                  if (t.has(i)) t.delete(i);
                  else t.add(i);
                  return t;
                })
              }
              className="flex w-full cursor-pointer items-center gap-3 border-b border-border px-4 py-3 text-left last:border-b-0 disabled:cursor-default"
            >
              <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-md border", lista ? "border-emerald-600 bg-emerald-600 text-white" : "border-border")}>
                {lista && <Check className="h-4 w-4" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn("block text-sm font-medium", lista && "text-muted-foreground line-through")}>
                  {p.nombre} ×{p.qty}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {[p.sku, p.donde].filter(Boolean).join(" · ")}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {n.estado === "por_tomar" ? (
        <Button className="h-11 w-full" disabled={pending} onClick={() => correr(() => tomarNota(n.id), "Es tuya", false)}>
          Tomarla
        </Button>
      ) : mia ? (
        <div className="space-y-2">
          {faltan > 0 && <p className="text-center text-sm text-amber-800 dark:text-amber-300">Faltan {faltan} {faltan === 1 ? "pieza" : "piezas"} por marcar</p>}
          <Button className="h-11 w-full" disabled={pending || faltan > 0} onClick={() => correr(() => marcarSurtida(n.id), `Surtida · regresa a ${regresaA}`)}>
            Marcar surtida · regresa a {regresaA}
          </Button>
          <Button variant="secondary" className="h-10 w-full" disabled={pending} onClick={() => correr(() => soltarNota(n.id), "La soltaste: vuelve a todos")}>
            Soltarla (que la tome otro)
          </Button>
        </div>
      ) : null}
    </div>
  );
}
