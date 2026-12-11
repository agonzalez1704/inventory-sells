import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { SignInButton } from "@clerk/nextjs";
import { MapPin } from "lucide-react";
import { MARCA } from "@/lib/marca";
import { formatMXN } from "@/lib/money";
import { cn } from "@/lib/utils";
import { ventaPorToken } from "@/modules/qr/publica";
import { Escaneo } from "@/modules/qr/Escaneo";
import { Refrescar } from "@/modules/qr/Refrescar";

export const metadata: Metadata = { title: "Tu compra", robots: { index: false } };

const TZ = "America/Mexico_City";
const dia = (iso: string) => new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: TZ });
const hora = (iso: string) => new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: TZ });
const Marco = ({ children }: { children: React.ReactNode }) => (
  <div className="mx-auto max-w-md space-y-4 px-4 py-6">{children}</div>
);

// The ticket's QR (Ruli). Anyone reads the sale; staff signed in also act on
// it, by role (see Escaneo).
export default function VentaQrPage({ params }: { params: Promise<{ token: string }> }) {
  if (MARCA.id !== "ruli") notFound();
  return (
    <Suspense
      fallback={
        <Marco>
          <div className="h-40 animate-pulse rounded-2xl bg-muted" />
          <div className="h-64 animate-pulse rounded-2xl bg-muted" />
        </Marco>
      }
    >
      <Contenido params={params} />
    </Suspense>
  );
}

async function Contenido({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [v, { userId }] = await Promise.all([ventaPorToken(token), auth()]);
  if (!v) notFound();
  const folio = v.id.replace(/-/g, "").slice(0, 8).toUpperCase();
  const actual = [...v.pasos].reverse().find((p) => p.at);

  return (
    <Marco>
      <p className="text-sm font-semibold tracking-wide text-muted-foreground">{MARCA.tienda.nombre}</p>
      {userId && <Escaneo token={token} credito={v.credito} />}
      <section className="rounded-2xl border border-border bg-background p-5">
        <p className="text-xs text-muted-foreground">Tu compra · {v.credito ? "Nota" : "Venta"} {folio}</p>
        <h1 className="mt-1 text-2xl font-semibold">{actual?.label ?? "Recibimos tu pedido"}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {dia(v.fecha)} · {v.cliente} · {v.domicilio ? "Envío a domicilio" : "En mostrador"}
        </p>
        <ol className="mt-4 space-y-2">
          {v.pasos.map((p) => (
            <li key={p.label} className="flex items-center gap-2 text-sm">
              <span className={cn("h-2.5 w-2.5 rounded-full", p.at ? "bg-emerald-600" : "border border-border")} />
              <span className={p.at ? "" : "text-muted-foreground"}>{p.label}</span>
              {p.at && <span className="text-muted-foreground">· {hora(p.at)}</span>}
            </li>
          ))}
        </ol>
      </section>
      {v.en_camino && <Refrescar cadaSeg={30} />}
      {v.rastreo && (
        <a
          href={v.rastreo.mapa}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
        >
          <span className="min-w-0">
            <span className="block font-semibold">Ver dónde va {v.rastreo.repartidor ?? "tu pedido"}</span>
            <span className="block text-sm opacity-80">
              {v.rastreo.hace_min < 1 ? "Ubicación de hace un momento" : `Ubicación de hace ${v.rastreo.hace_min} min`}
            </span>
          </span>
          <MapPin aria-hidden className="h-5 w-5 shrink-0" />
        </a>
      )}
      <section className="rounded-2xl border border-border bg-background p-5">
        {v.items.map((i, k) => (
          <div key={k} className="flex justify-between gap-3 py-1 text-sm">
            <span>
              {i.qty} × {i.nombre}
            </span>
            <span className="tabular-nums">{formatMXN(i.total_cents)}</span>
          </div>
        ))}
        <div className="mt-2 flex justify-between border-t border-border pt-2 font-semibold">
          <span>Total</span>
          <span className="tabular-nums">{formatMXN(v.total_cents)}</span>
        </div>
      </section>
      {!userId && (
        <p className="text-center text-xs text-muted-foreground">
          ¿Eres del equipo?{" "}
          <SignInButton mode="modal" forceRedirectUrl={`/v/${token}`}>
            <button type="button" className="cursor-pointer underline">
              Entrar
            </button>
          </SignInButton>
        </p>
      )}
    </Marco>
  );
}
