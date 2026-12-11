"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Navigation, Phone, Truck } from "lucide-react";
import { formatMXN } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";
import { Badge } from "@/components/ui/badge";
import { BarraInferior } from "@/components/ui/barra-inferior";
import { ICONO, MorphIcon } from "@/components/ui/morph-icon";
import { EscanerQR } from "@/modules/inventory/EscanerQR";
import { cn } from "@/lib/utils";
import { Rastreo } from "./Rastreo";
import { avisarNoPago, cobrarEntrega, marcarEntregada, type Entrega, type MetodoCobro, type MisEntregas } from "./actions";

const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: "America/Mexico_City" });

const minutos = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));

/** The token inside a scanned ticket QR: its /v/<token> link, or the bare key. */
function tokenDe(texto: string): string | null {
  const t = texto.trim();
  return t.match(/\/v\/([A-Za-z0-9]{16,64})(?:[/?#]|$)/)?.[1] ?? (/^[a-f0-9]{32}$/i.test(t) ? t : null);
}

/**
 * The repartidor's screen: only what it takes to deliver — address, who
 * receives, pieces, whether it is on credit. No debt, no balance.
 */
export function Entregas({ entregas: { mias: entregas, porRecoger, efectivo_cents } }: { entregas: MisEntregas }) {
  const router = useRouter();
  const [escaneando, setEscaneando] = useState(false);
  const cerrar = useCallback(() => setEscaneando(false), []);
  // Delivered but not yet collected stays on top; once reported it waits below.
  const porCobrar = (e: Entrega) => e.cobrar && !e.reportado;
  const pendientes = entregas.filter((e) => !e.entregada_at || porCobrar(e));
  const hechas = entregas.filter((e) => e.entregada_at && !porCobrar(e));

  function leido(texto: string) {
    const token = tokenDe(texto);
    if (!token) {
      toast.error("Ese QR no es de un ticket");
      return;
    }
    setEscaneando(false);
    router.push(`/v/${token}`);
  }

  return (
    <section className="mx-auto max-w-xl space-y-5 pb-28 lg:pb-0">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Mis entregas</h1>
          <p className="mt-1 text-sm text-muted-foreground">Escanea el QR del ticket para llevarte una entrega.</p>
        </div>
        <Button className="hidden lg:inline-flex" onClick={() => setEscaneando(true)}>
          <BotonEscanear /> Escanear ticket
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border border-border bg-background px-4 py-3 shadow-card">
          <p className="text-xs text-muted-foreground">Traes en efectivo</p>
          <p className="mt-0.5 text-lg font-semibold tabular-nums">{formatMXN(efectivo_cents)}</p>
        </div>
        <div className="rounded-xl border border-border bg-background px-4 py-3 shadow-card">
          <p className="text-xs text-muted-foreground">Entregadas hoy</p>
          <p className="mt-0.5 text-lg font-semibold tabular-nums">{hechas.length}</p>
        </div>
      </div>

      {entregas.some((e) => !e.entregada_at) && <Rastreo />}

      {pendientes.length > 0 && (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-muted-foreground">En camino · {pendientes.length}</p>
          {pendientes.map((e) => (
            <Tarjeta key={e.id} e={e} />
          ))}
        </div>
      )}

      {porRecoger.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-muted-foreground">Por recoger en mostrador · {porRecoger.length}</p>
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background shadow-card">
            {porRecoger.map((p) => (
              <li key={p.id} className="flex items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{p.cliente}</p>
                  <p className="truncate text-sm text-muted-foreground">{p.direccion ?? "Sin dirección"}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {p.piezas} {p.piezas === 1 ? "pieza" : "piezas"} · lista hace {minutos(p.lista_at)} min
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {p.ruta === "expres" && <Badge tone="danger">Exprés</Badge>}
                  {p.cobrar ? <Badge tone="warning">Cobras {formatMXN(p.total_cents)}</Badge> : <Badge>No cobras</Badge>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        pendientes.length === 0 && (
          <EmptyState icon={Truck} title="Nada por recoger" description="Cuando un vendedor marque una venta lista para recoger, te llega aviso y aparece aquí." />
        )
      )}

      {hechas.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-muted-foreground">Entregadas hoy</p>
          {hechas.map((e) => (
            <div key={e.id} className="flex justify-between gap-3 rounded-xl border border-border px-4 py-2 text-sm">
              <span className="truncate">{e.cliente}</span>
              <span className="shrink-0 text-muted-foreground">
                {e.cobrada ? "Cobrada · " : e.reportado ? `Cobro reportado ${formatMXN(e.reportado.monto_cents)} · por confirmar · ` : ""}
                {hora(e.entregada_at!)}
              </span>
            </div>
          ))}
        </div>
      )}

      <BarraInferior>
        <Button size="lg" className="w-full" onClick={() => setEscaneando(true)}>
          <BotonEscanear /> Escanear ticket
        </Button>
      </BarraInferior>
      {escaneando && <EscanerQR onCodigo={leido} onClose={cerrar} />}
    </section>
  );
}

/** QR ↔ scan frame, every couple of seconds: the button says what it does. */
function BotonEscanear() {
  const [marco, setMarco] = useState(false);
  useEffect(() => {
    const i = setInterval(() => setMarco((m) => !m), 1800);
    return () => clearInterval(i);
  }, []);
  return <MorphIcon icon={marco ? ICONO.scan : ICONO.qr} spring="smooth" size={18} reducedMotion="user" />;
}

function Tarjeta({ e }: { e: Entrega }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [recibio, setRecibio] = useState("");
  const [metodo, setMetodo] = useState<MetodoCobro | null>(null);
  const tel = (e.recibe ?? "").replace(/\D/g, "").slice(-10);

  function entregar() {
    start(async () => {
      const r = await marcarEntregada(e.id, recibio);
      if (!r.ok) toast.error(r.error);
      else {
        toast.success("Entregada");
        router.refresh();
      }
    });
  }

  function correr(fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) {
    start(async () => {
      const r = await fn();
      if (!r.ok) toast.error(r.error ?? "No se pudo");
      else {
        toast.success(ok);
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-3 rounded-2xl border border-border bg-background p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[17px] font-semibold">{e.cliente}</p>
          <p className="text-xs text-muted-foreground">
            {e.ruta === "expres" ? "Exprés" : "Ruta"}
            {e.en_camino_at ? ` · salió ${hora(e.en_camino_at)}` : ""}
          </p>
        </div>
        <span className="text-right text-sm">
          <span className="block font-semibold tabular-nums">{formatMXN(e.total_cents)}</span>
          {e.cobrar ? (
            <span className="block text-xs font-semibold text-amber-800 dark:text-amber-300">Cobras al entregar</span>
          ) : (
            <span className="block text-xs text-muted-foreground">{e.credito ? "A crédito · no se cobra" : "Pagada"}</span>
          )}
        </span>
      </div>
      <p className="text-sm">
        {e.direccion}
        {e.recibe && <span className="block text-muted-foreground">Recibe: {e.recibe}</span>}
      </p>
      <div className="flex gap-2">
        {e.mapa && (
          <a
            href={e.mapa}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border text-sm font-medium"
          >
            <Navigation className="h-4 w-4" /> Ver ruta
          </a>
        )}
        {tel.length === 10 && (
          <a href={`tel:${tel}`} className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border text-sm font-medium">
            <Phone className="h-4 w-4" /> Llamar
          </a>
        )}
      </div>
      <ul className="rounded-xl bg-muted/50 px-3 py-2 text-sm">
        {e.piezas.map((p, i) => (
          <li key={i}>
            {p.qty} × {p.nombre}
          </li>
        ))}
      </ul>
      {e.entregada_at ? (
        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
          <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">Entregada · falta cobrar {formatMXN(e.total_cents)}</p>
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
                  "h-9 flex-1 cursor-pointer rounded-lg border bg-background text-sm font-medium",
                  metodo === k ? "border-foreground" : "border-border text-muted-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <Button className="h-11 w-full" disabled={pending || !metodo} onClick={() => metodo && correr(() => cobrarEntrega(e.id, metodo), "Cobro reportado: falta que lo confirmen")}>
            Reportar cobro
          </Button>
          <button
            type="button"
            disabled={pending}
            onClick={() => correr(() => avisarNoPago(e.id), "Se avisó al vendedor")}
            className="w-full cursor-pointer text-center text-sm text-amber-900 underline-offset-2 hover:underline dark:text-amber-200"
          >
            No pagó · avisar al vendedor
          </button>
        </div>
      ) : (
        <>
          <Input value={recibio} onChange={(ev) => setRecibio(ev.target.value)} placeholder="¿Quién recibió?" className="h-10 text-base sm:text-sm" />
          <Button className="h-11 w-full" disabled={pending} onClick={entregar}>
            Marcar entregada
          </Button>
        </>
      )}
    </div>
  );
}
