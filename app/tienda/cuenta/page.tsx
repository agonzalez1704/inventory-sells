import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MARCA } from "@/lib/marca";
import { formatPrecio } from "@/lib/money";
import { cn } from "@/lib/utils";
import { NOMBRE_TIPO } from "@/modules/precios/reglas";
import { miCuenta } from "@/modules/tienda/cuenta-actions";
import type { ClienteCuenta } from "@/modules/tienda/cuenta";
import { estadoDeCuenta, nombresEncargados, pedidosDeNumero } from "@/modules/tienda/mi-cuenta";
import { EntrarMiCuenta, SalirMiCuenta } from "@/modules/tienda/MiCuentaEntrar";
import Loading from "./loading";

export const metadata: Metadata = { title: "Mi cuenta", robots: { index: false } };

const caja = "rounded-2xl border border-border bg-background p-4 sm:p-5";
const dia = (iso: string) =>
  new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" });
const lista = (ns: string[]) => new Intl.ListFormat("es", { type: "conjunction" }).format(ns);

// The customer's account in the store (Ruli). Who is looking decides what
// shows: an "encargado" number sees debt, statement and purchases; any other
// number of the customer sees only what it ordered itself, without amounts.
export default function MiCuentaPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  if (MARCA.id !== "ruli") notFound();
  return (
    <Suspense fallback={<Loading />}>
      <Contenido searchParams={searchParams} />
    </Suspense>
  );
}

// Same box as loading.tsx, so the skeleton and the page line up.
const Marco = ({ children }: { children: React.ReactNode }) => (
  <div className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6 sm:py-10">{children}</div>
);

async function Contenido({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const [{ c }, cuenta] = await Promise.all([searchParams, miCuenta()]);

  if (!cuenta)
    return (
      <Marco>
        <h1 className="text-2xl font-semibold text-foreground">Mi cuenta</h1>
        <EntrarMiCuenta />
      </Marco>
    );

  if (!cuenta.clientes.length)
    return (
      <Marco>
        <Encabezado titulo="Mi cuenta" sub={`Entraste con ${cuenta.telefono}`} />
        <section className={caja}>
          <p className="text-sm font-semibold text-foreground">Este número no está en ninguna cuenta</p>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Pide en la refaccionaria que lo agreguen a tu ficha de cliente. Mientras, puedes comprar de contado.
          </p>
        </section>
      </Marco>
    );

  const cliente = cuenta.clientes.find((x) => x.id === c) ?? cuenta.clientes[0];
  const tipo = cliente.tipo !== "publico" ? NOMBRE_TIPO[cliente.tipo] : null;

  return (
    <Marco>
      <Encabezado
        titulo={cliente.nombre}
        sub={[cliente.numero != null && `Cliente #${cliente.numero}`, tipo, `entraste con ${cuenta.telefono}`].filter(Boolean).join(" · ")}
      />
      {cuenta.clientes.length > 1 && (
        <nav aria-label="Tus cuentas" className="flex flex-wrap gap-2">
          {cuenta.clientes.map((x) => (
            <Link
              key={x.id}
              href={`/tienda/cuenta?c=${x.id}`}
              aria-current={x.id === cliente.id ? "page" : undefined}
              className={cn(
                "inline-flex min-h-10 items-center rounded-xl px-3.5 text-sm font-medium",
                x.id === cliente.id ? "bg-foreground text-background" : "border border-border bg-background text-foreground",
              )}
            >
              {x.nombre}
            </Link>
          ))}
        </nav>
      )}
      {cliente.encargado ? <DeEncargado cliente={cliente} /> : <SinAcceso cliente={cliente} telefono={cuenta.telefono} />}
    </Marco>
  );
}

function Encabezado({ titulo, sub }: { titulo: string; sub: string }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-muted-foreground">Mi cuenta</p>
        <h1 className="truncate text-2xl font-semibold text-foreground">{titulo}</h1>
        <p className="text-[13px] text-muted-foreground">{sub}</p>
      </div>
      <SalirMiCuenta />
    </header>
  );
}

async function DeEncargado({ cliente }: { cliente: ClienteCuenta }) {
  const cr = cliente.credito;
  const { movimientos, compras } = await estadoDeCuenta(cliente.id, cr?.deuda_cents ?? 0);
  const disponible = cr?.limite_cents != null ? Math.max(0, cr.limite_cents - cr.deuda_cents) : null;

  return (
    <>
      {cr && (
        <section className={cn(caja, "space-y-3")}>
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
            <div>
              <p className="text-[13px] text-muted-foreground">Debes hoy</p>
              <p className="text-3xl font-semibold tabular-nums text-foreground">{formatPrecio(cr.deuda_cents)}</p>
            </div>
            {disponible != null && (
              <div className="text-right">
                <p className="text-[13px] text-muted-foreground">Disponible</p>
                <p className="text-xl font-semibold tabular-nums text-green-700">{formatPrecio(disponible)}</p>
                <p className="text-xs text-muted-foreground">Límite {formatPrecio(cr.limite_cents!)}</p>
              </div>
            )}
          </div>
          {cr.bloqueo && (
            <p className="rounded-xl bg-amber-50 p-3 text-[13px] leading-relaxed text-amber-800">
              <b>Tu crédito está pausado.</b> {cr.bloqueo}
            </p>
          )}
          <p className="text-[13px] text-muted-foreground">Cada nota vence a {cr.dias === 1 ? "1 día" : `los ${cr.dias} días`}.</p>
        </section>
      )}

      {movimientos.length > 0 && (
        <section className={caja}>
          <h2 className="text-[15px] font-semibold text-foreground">Estado de cuenta</h2>
          <ul className="mt-2 divide-y divide-border">
            {movimientos.map((m) => (
              <li key={`${m.tipo}-${m.id}`} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{m.titulo}</p>
                  <p className="truncate text-[13px] text-muted-foreground">{[dia(m.fecha), m.detalle].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <p className={cn("text-sm font-semibold", m.monto_cents < 0 ? "text-green-700" : "text-foreground")}>
                    {m.monto_cents < 0 ? "−" : "+"}
                    {formatPrecio(Math.abs(m.monto_cents))}
                  </p>
                  <p className="text-xs text-muted-foreground">saldo {formatPrecio(m.saldo_cents)}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={caja}>
        <h2 className="text-[15px] font-semibold text-foreground">Compras</h2>
        {compras.length === 0 ? (
          <p className="mt-2 text-[13px] text-muted-foreground">Aún no hay compras en esta cuenta.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {compras.map((v) => (
              <li key={v.id} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {v.folio} · {dia(v.fecha)}
                    {v.pidio && <span className="font-normal text-muted-foreground"> · pidió {v.pidio}</span>}
                  </p>
                  <p className="line-clamp-2 text-[13px] text-muted-foreground">{v.piezas || "Sin detalle"}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-sm font-semibold tabular-nums text-foreground">{formatPrecio(v.total_cents)}</p>
                  <p className="text-xs text-muted-foreground">{v.estado}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

async function SinAcceso({ cliente, telefono }: { cliente: ClienteCuenta; telefono: string }) {
  const [pedidos, encargados] = await Promise.all([pedidosDeNumero(cliente.id, telefono), nombresEncargados(cliente.id)]);
  return (
    <>
      <section className={caja}>
        <p className="text-sm font-semibold text-foreground">Puedes pedir a la cuenta de {cliente.nombre}</p>
        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
          Con su precio de cliente, de contado{cliente.credito ? " o firmando a la cuenta" : ""}. Si un pedido no pasa, te avisamos al pagar.
        </p>
      </section>
      <section className={caja}>
        <p className="text-sm font-semibold text-foreground">Deuda y estado de cuenta</p>
        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
          Solo los encargados de la cuenta los ven.
          {encargados.length > 0 && ` Encargados: ${lista(encargados)}.`}
        </p>
      </section>
      <section className={caja}>
        <h2 className="text-[15px] font-semibold text-foreground">Tus pedidos</h2>
        {pedidos.length === 0 ? (
          <p className="mt-2 text-[13px] text-muted-foreground">Aún no hay pedidos hechos desde este número.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {pedidos.map((p) => (
              <li key={p.id} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {p.folio} · {dia(p.fecha)}
                  </p>
                  <p className="line-clamp-2 text-[13px] text-muted-foreground">{p.piezas || "Sin detalle"}</p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">{p.estado}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">Solo lo que pediste desde este número, sin montos de la cuenta.</p>
      </section>
    </>
  );
}
