"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Search, FileText, Clock, AlertTriangle } from "lucide-react";
import { formatMXN } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/modal";
import { estadoTicket } from "./costo-ticket";
import { etiquetaCompra, folioVenta } from "./estado";
import { mandarPedidoDeCompra, marcarRecogida, ponerCostoCompra, type Compra, type CuentaPorPagar } from "./actions";

const fecha = (iso: string) =>
  new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso).toLocaleDateString("es-MX", { day: "2-digit", month: "short", year: "numeric" });

// Sum of the captured lines — what we compare against the invoice's own total.
export function capturado(c: Compra): number {
  return (c.compra_items ?? []).reduce((s, i) => s + Number(i.line_total_cents ?? 0), 0);
}

const sinCosto = (c: Compra) =>
  c.venta && c.estado === "recibida" ? (c.compra_items ?? []).filter((i) => !Number(i.costo_unitario_cents)) : [];

const ticketDe = (c: Compra) => (c.estado === "recibida" ? estadoTicket(c.ticket_at, c.compra_items ?? []) : null);

const porRecoger = (c: Compra) => !!c.venta && c.estado === "recibida" && !c.venta.recogida && !c.venta.anulada;

const FILTROS = [
  ["todas", "Todas", () => true],
  ["venta", "De una venta", (c: Compra) => !!c.venta],
  ["recoger", "Por recoger", porRecoger],
  ["costo", "Falta costo", (c: Compra) => sinCosto(c).length > 0],
  ["ticket", "Costo no coincide", (c: Compra) => ticketDe(c) === "no_coincide"],
] as const;

export function ComprasView({
  compras,
  porPagar,
}: {
  compras: Compra[];
  porPagar: CuentaPorPagar[];
}) {
  const [query, setQuery] = useState("");
  const [filtro, setFiltro] = useState<(typeof FILTROS)[number][0]>("todas");
  const [costoDe, setCostoDe] = useState<Compra | null>(null);

  const filtradas = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const pasa = FILTROS.find(([k]) => k === filtro)![2];
    return compras.filter(pasa).filter((c) => {
      const piezas = c.venta ? (c.compra_items ?? []).map((i) => `${i.products?.sku} ${i.products?.name}`).join(" ") + ` ${folioVenta(c.sale_id!)} ${c.venta.cliente ?? ""} ${c.venta.almacen ?? ""}` : "";
      const hay = `${c.folio_factura ?? ""} ${c.folio_pedido ?? ""} ${c.proveedores?.nombre ?? ""} ${piezas}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [compras, query, filtro]);

  const borradores = filtradas.filter((c) => c.estado === "borrador").length;

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Compras</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Facturas de proveedor y entrada de mercancía
            {borradores > 0 && ` · ${borradores} sin recibir`}
          </p>
        </div>
        <Link href="/compras/nueva">
          <Button>
            <Plus className="h-4 w-4" />
            Nueva compra
          </Button>
        </Link>
      </div>

      {porPagar.length > 0 && (
        <Card className="p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Por pagar a proveedores</p>
            <p className="font-semibold tabular-nums">
              {formatMXN(porPagar.reduce((s, p) => s + p.saldo_cents, 0))}
            </p>
          </div>
          <ul className="mt-3 space-y-1.5">
            {porPagar.map((p) => (
              <li key={p.proveedor_id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate">
                  {p.nombre}
                  <span className="ml-2 text-xs text-muted-foreground">
                    {p.facturas} {p.facturas === 1 ? "factura" : "facturas"}
                  </span>
                  {p.vencidas > 0 && (
                    <Badge tone="warning" className="ml-2">
                      {p.vencidas} vencida{p.vencidas === 1 ? "" : "s"}
                    </Badge>
                  )}
                  {p.favor_cents > 0 && (
                    <Badge tone="success" className="ml-2">
                      {formatMXN(p.favor_cents)} a favor
                    </Badge>
                  )}
                </span>
                <span
                  className={cn(
                    "shrink-0 tabular-nums",
                    p.saldo_cents < 0 && "text-emerald-600 dark:text-emerald-400",
                  )}
                >
                  {p.saldo_cents < 0
                    ? `${formatMXN(-p.saldo_cents)} a favor`
                    : formatMXN(p.saldo_cents)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar por folio, venta, cliente o proveedor…"
          className="h-10 pl-9"
        />
      </div>

      {compras.some((c) => c.venta) && (
        <div className="flex flex-wrap gap-2">
          {FILTROS.map(([k, nombre, pasa]) => (
            <button
              key={k}
              type="button"
              aria-pressed={filtro === k}
              onClick={() => setFiltro(k)}
              className={cn(
                "h-10 cursor-pointer rounded-full border px-4 text-sm font-medium tabular-nums",
                filtro === k ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:bg-muted",
              )}
            >
              {nombre}
              {k !== "todas" && ` · ${compras.filter(pasa).length}`}
            </button>
          ))}
        </div>
      )}

      {filtradas.length === 0 ? (
        <EmptyState
          icon={FileText}
          title={compras.length === 0 ? "Sin compras" : "Sin resultados"}
          description={
            compras.length === 0
              ? "Captura la factura de tu proveedor para que la mercancía entre al inventario."
              : "Prueba con otro folio o proveedor."
          }
        />
      ) : (
        <div className="space-y-2.5">
          {filtradas.map((c) => {
            const cap = capturado(c);
            const descuadre = c.total_factura_cents > 0 && cap !== c.total_factura_cents;
            return (
              <Card key={c.id} className="transition-colors hover:bg-muted/40">
                <Link href={`/compras/${c.id}`} className="block p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium">{c.folio_factura || c.folio_pedido || "Sin folio"}</p>
                        <Badge tone={etiquetaCompra(c).tono}>{etiquetaCompra(c).texto}</Badge>
                        {c.venta && <InsigniasVenta c={c} />}
                        {c.condicion === "credito" && (
                          <Badge tone="neutral">
                            <Clock className="mr-1 inline h-3 w-3" />
                            {c.dias_credito} días
                          </Badge>
                        )}
                        {c.pronto_pago && <Badge tone="accent">Pronto pago</Badge>}
                        {descuadre && c.estado !== "cancelada" && (
                          <Badge tone="warning">
                            <AlertTriangle className="mr-1 inline h-3 w-3" />
                            No cuadra
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {c.proveedores?.nombre ?? "—"} · {fecha(c.fecha_ingreso)}
                        {c.condicion === "credito" && ` · vence ${fecha(c.vence_el)}`}
                      </p>
                      {c.venta && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {(c.compra_items ?? []).map((i) => `${i.qty} × ${i.products?.name ?? "Pieza"}`).join(", ")}
                          {c.venta.almacen && ` · ${c.venta.almacen}`}
                          {` · la vendió ${c.venta.vendedor ?? "alguien"} a ${c.venta.cliente ?? "Mostrador"}, ${cuando(c.created_at)}`}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-medium tabular-nums">
                        {c.venta && !c.total_factura_cents && !cap ? "Sin costo" : formatMXN(c.total_factura_cents || cap)}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {(c.compra_items ?? []).reduce((s, i) => s + Number(i.qty ?? 0), 0)} piezas
                      </p>
                    </div>
                  </div>
                </Link>
                {c.venta && c.estado === "recibida" && <AccionesVenta c={c} onCosto={() => setCostoDe(c)} />}
              </Card>
            );
          })}
        </div>
      )}
      {costoDe && <PonerCosto compra={costoDe} onClose={() => setCostoDe(null)} />}
    </section>
  );
}

const cuando = (iso: string) => new Date(iso).toLocaleString("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function InsigniasVenta({ c }: { c: Compra }) {
  const v = c.venta!;
  const ticket = ticketDe(c);
  return (
    <>
      <Badge tone="neutral">Venta {folioVenta(c.sale_id!)}</Badge>
      {c.estado === "recibida" && (
        <>
          {v.anulada && <Badge tone="danger">Venta anulada</Badge>}
          {v.saldo_cents > 0 && <Badge tone="warning">Por pagar</Badge>}
          {sinCosto(c).length > 0 && <Badge tone="danger">Falta costo</Badge>}
          {ticket === "no_coincide" && <Badge tone="danger">Costo no coincide</Badge>}
          {ticket === "revisar" && <Badge tone="warning">Revisar ticket</Badge>}
          {ticket === "coincide" && <Badge tone="success">Costo coincide</Badge>}
          {v.contesto ? (
            <Badge tone="success">Contestó</Badge>
          ) : v.enviado ? (
            <Badge tone="success">WhatsApp enviado</Badge>
          ) : (
            <Badge tone="danger">Pedido sin enviar</Badge>
          )}
        </>
      )}
    </>
  );
}

function AccionesVenta({ c, onCosto }: { c: Compra; onCosto: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const v = c.venta!;
  const falta = sinCosto(c).length > 0;
  const enviar = !v.enviado && !v.anulada;
  return (
    <div className="flex flex-wrap gap-2 px-4 pb-4">
      {porRecoger(c) && <BotonRecogida compraId={c.id} />}
      {!v.anulada && (
        <Button asChild variant="secondary">
          <Link href={`/mis-ventas?venta=${c.sale_id}`}>Ver venta</Link>
        </Button>
      )}
      {v.contesto && v.chat && (
        <Button asChild variant="secondary">
          <Link href={`/asesor?chat=${encodeURIComponent(v.chat)}`}>Ver respuesta</Link>
        </Button>
      )}
      {enviar && (
        <Button
          variant="secondary"
          loading={pending}
          onClick={() =>
            start(async () => {
              const r = await mandarPedidoDeCompra(c.id);
              if (r.ok) toast.success("Pedido enviado");
              else toast.error(r.error);
              router.refresh();
            })
          }
        >
          Enviar pedido
        </Button>
      )}
      {falta && (
        <Button variant="secondary" onClick={onCosto}>
          Poner costo
        </Button>
      )}
    </div>
  );
}

/** "Ya se recogió", with a way back for a wrong tap. */
export function BotonRecogida({ compraId }: { compraId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  function marcar(recogida: boolean) {
    start(async () => {
      const r = await marcarRecogida(compraId, recogida);
      if (!r.ok) return void toast.error(r.error);
      if (recogida) toast.success("Marcada como recogida", { action: { label: "Deshacer", onClick: () => marcar(false) } });
      router.refresh();
    });
  }
  return (
    <Button onClick={() => marcar(true)} loading={pending}>
      Ya se recogió
    </Button>
  );
}

function PonerCosto({ compra, onClose }: { compra: Compra; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [costos, setCostos] = useState<Record<string, string>>({});
  const items = sinCosto(compra);
  const listos = items
    .map((i) => ({ itemId: i.id, pesos: Number((costos[i.id] ?? "").replace(/,/g, "")) }))
    .filter((x) => x.pesos > 0);
  return (
    <Modal open onClose={onClose} title={`Costo · ${compra.proveedores?.nombre ?? "Compra"}`} className="max-w-md">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!listos.length) return;
          start(async () => {
            const r = await ponerCostoCompra(listos);
            if (!r.ok) return void toast.error(r.error);
            toast.success("Costo guardado");
            onClose();
            router.refresh();
          });
        }}
      >
        {items.map((i) => (
          <label key={i.id} className="block space-y-1.5">
            <span className="text-sm font-medium">
              {i.qty} × {i.products?.name ?? "Pieza"}
            </span>
            <Input
              inputMode="decimal"
              placeholder="Costo de cada una, en pesos"
              value={costos[i.id] ?? ""}
              onChange={(e) => setCostos((m) => ({ ...m, [i.id]: e.target.value }))}
              className="h-11 text-base sm:text-sm"
            />
          </label>
        ))}
        <Button type="submit" className="h-11 w-full" loading={pending} disabled={!listos.length}>
          Guardar costo
        </Button>
      </form>
    </Modal>
  );
}
