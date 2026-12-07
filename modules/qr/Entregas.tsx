"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MapPin, Phone, Truck } from "lucide-react";
import { formatMXN } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";
import { marcarEntregada, type Entrega } from "./actions";

const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: "America/Mexico_City" });

/**
 * The repartidor's screen: only what it takes to deliver — address, who
 * receives, pieces, whether it is on credit. No debt, no balance.
 */
export function Entregas({ entregas }: { entregas: Entrega[] }) {
  const pendientes = entregas.filter((e) => !e.entregada_at);
  const hechas = entregas.filter((e) => e.entregada_at);
  return (
    <section className="mx-auto max-w-xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Mis entregas</h1>
        <p className="mt-1 text-sm text-muted-foreground">Escanea el QR del ticket para llevarte una entrega.</p>
      </div>
      {pendientes.length === 0 ? (
        <EmptyState icon={Truck} title="Nada en camino" description="Cuando escanees un ticket a domicilio ya surtido, aparece aquí." />
      ) : (
        pendientes.map((e) => <Tarjeta key={e.id} e={e} />)
      )}
      {hechas.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-muted-foreground">Entregadas hoy</p>
          {hechas.map((e) => (
            <div key={e.id} className="flex justify-between rounded-xl border border-border px-4 py-2 text-sm">
              <span>{e.cliente}</span>
              <span className="text-muted-foreground">{hora(e.entregada_at!)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function Tarjeta({ e }: { e: Entrega }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [recibio, setRecibio] = useState("");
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
          <span className="block text-xs text-muted-foreground">{e.credito ? "A crédito · no se cobra" : "Pagada"}</span>
        </span>
      </div>
      <p className="text-sm">
        {e.direccion}
        {e.recibe && <span className="block text-muted-foreground">Recibe: {e.recibe}</span>}
      </p>
      <div className="flex gap-2">
        {e.direccion && (
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(e.direccion)}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border text-sm font-medium"
          >
            <MapPin className="h-4 w-4" /> Abrir mapa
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
      <Input value={recibio} onChange={(ev) => setRecibio(ev.target.value)} placeholder="¿Quién recibió?" className="h-10 text-base sm:text-sm" />
      <Button className="h-11 w-full" disabled={pending} onClick={entregar}>
        Marcar entregada
      </Button>
    </div>
  );
}
