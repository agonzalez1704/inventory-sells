"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bell, Navigation, Package } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatMXN } from "@/lib/money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ICONO, MorphIcon } from "@/components/ui/morph-icon";
import type { Destino } from "./actions";

const DESHACER_MS = 5 * 60_000;

/**
 * A repartidor just took a delivery. Its own animation on purpose: the green
 * check belongs to a delivery that closed, not to one that starts. The truck
 * drives in, the package lands on it, and it keeps rolling.
 */
export function EsTuya({
  destino,
  wa,
  puedeDeshacer,
  deshaciendo,
  onDeshacer,
}: {
  destino: Destino;
  wa: boolean;
  puedeDeshacer: boolean;
  deshaciendo: boolean;
  onDeshacer: () => void;
}) {
  // The WhatsApp already went out on the server; the badge still shows the
  // step, so the repartidor reads what happened instead of a static line.
  const [avisado, setAvisado] = useState(false);
  const [resta, setResta] = useState(DESHACER_MS);
  useEffect(() => {
    const t = setTimeout(() => setAvisado(true), 1300);
    const inicio = Date.now();
    const i = setInterval(() => setResta(Math.max(0, DESHACER_MS - (Date.now() - inicio))), 1000);
    return () => {
      clearTimeout(t);
      clearInterval(i);
    };
  }, []);
  const mmss = `${Math.floor(resta / 60_000)}:${String(Math.floor((resta % 60_000) / 1000)).padStart(2, "0")}`;
  const nombre = destino.yo?.split(" ")[0];

  return (
    <section className="rounded-2xl border border-border bg-background px-5 pt-8 pb-5 text-center shadow-card">
      <div className="relative mx-auto h-[132px] w-[200px] overflow-hidden" aria-hidden>
        <div className="absolute top-1.5 left-1/2 -ml-[58px] h-[116px] w-[116px] rounded-full bg-brand-soft" />
        <div className="absolute top-2.5 left-1/2 -ml-0.5 animate-paquete-cae motion-reduce:animate-none">
          <div className="flex h-[34px] w-[34px] items-center justify-center rounded-[9px] bg-foreground text-background">
            <Package className="h-[22px] w-[22px]" strokeWidth={1.8} />
          </div>
        </div>
        <div className="absolute top-[38px] left-1/2 -ml-10 animate-camion-entra motion-reduce:animate-none">
          <svg
            viewBox="0 0 24 24"
            className="block h-20 w-20 animate-camion-bote fill-none stroke-brand motion-reduce:animate-none"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="7" cy="17" r="2" />
            <circle cx="17" cy="17" r="2" />
            <path d="M5 17H3v-4M2 5h11v12m-4 0h6m4 0h2v-6h-8m0-5h5l3 5M3 9h4" />
          </svg>
        </div>
        <div className="absolute inset-x-3 bottom-1.5 h-[3px] animate-calle rounded-sm bg-[repeating-linear-gradient(90deg,var(--color-border)_0_20px,transparent_20px_40px)] motion-reduce:animate-none" />
      </div>

      <h1 className="mt-4 animate-sube text-[26px] font-semibold tracking-tight [animation-delay:.9s]">
        Es tuya{nombre ? `, ${nombre}` : ""}
      </h1>
      <p className="animate-sube text-sm text-muted-foreground [animation-delay:.9s]">
        Nota {destino.folio} · {destino.cliente}
      </p>

      <div className="mt-4 flex animate-sube flex-col items-center gap-1.5 [animation-delay:1.05s]">
        <Badge tone={!avisado ? "neutral" : wa ? "success" : "warning"} className="transition-colors">
          <MorphIcon
            icon={!avisado ? ICONO.loader : wa ? ICONO.checks : ICONO.phone}
            spring="bouncy"
            size={13}
            className={cn(!avisado && "animate-spin")}
          />
          {!avisado
            ? "Avisando al cliente por WhatsApp…"
            : wa
              ? "Al cliente le llegó WhatsApp"
              : "No salió el WhatsApp · avísale por teléfono"}
        </Badge>
        {destino.vendedor && (
          <Badge>
            <Bell className="h-[13px] w-[13px]" /> Aviso a {destino.vendedor.split(" ")[0]} (vendedor)
          </Badge>
        )}
      </div>

      <div className="mt-5 animate-sube rounded-xl border border-border px-4 py-3 text-left [animation-delay:1.2s]">
        <p className="text-xs text-muted-foreground">Destino</p>
        <p className="text-[15px] font-semibold">{destino.direccion ?? "Sin dirección: pregúntale al vendedor"}</p>
        {destino.recibe && <p className="text-sm text-muted-foreground">Recibe: {destino.recibe}</p>}
        {destino.cobrar_cents != null ? (
          <p className="mt-1 text-sm font-medium text-amber-700 dark:text-amber-300">Cobras {formatMXN(destino.cobrar_cents)} al entregar</p>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">No cobras: ya está pagada o va a crédito</p>
        )}
      </div>

      <div className="mt-5 space-y-2">
        {destino.ruta && (
          <Button asChild size="lg" className="w-full">
            <a href={destino.ruta} target="_blank" rel="noreferrer">
              <Navigation className="h-4 w-4" /> Ver ruta
            </a>
          </Button>
        )}
        <Button asChild size="lg" variant={destino.ruta ? "secondary" : "primary"} className="w-full">
          <Link href="/entregas">Ver mis entregas</Link>
        </Button>
        {puedeDeshacer && resta > 0 && (
          <Button variant="ghost" className="h-10 w-full text-muted-foreground" disabled={deshaciendo} onClick={onDeshacer}>
            Deshacer · {mmss}
          </Button>
        )}
      </div>
    </section>
  );
}
