"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRightToLine, Receipt, ShieldCheck, Undo2 } from "lucide-react";
import { formatMXN } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { PrintTicketButtons } from "@/components/ticket/PrintTicketButtons";
import { GarantiaModal } from "@/modules/garantias/GarantiaModal";
import type { PickerCustomer } from "@/modules/customers/CustomerPicker";
import { DevolucionPanel } from "./DevolucionPanel";
import { OrigenVenta } from "./OrigenVenta";
import type { TicketTienda } from "./PanelVenta";
import type { SaleWithItems } from "./RecentSales";
import type { VentaLista } from "./VentasView";

export type NotaFila = {
  id: string;
  created_at: string;
  cliente: string;
  vendedor: string;
  mia: boolean;
  credito: boolean;
  pendiente: boolean;
  /** null: a colleague's note — no amounts. */
  total_cents: number | null;
  devuelto_cents: number;
  entrega: string | null;
  piezas: { nombre: string; sku: string | null; qty: number }[];
  venta: VentaLista | null;
};
export type PorVendedor = { id: string; nombre: string; notas: number; vendido: number; devoluciones: number };
type Resumen = {
  vendidoCents: number;
  creditoCents: number;
  contadoCents: number;
  notas: number;
  notasCredito: number;
  devCents: number;
  devCount: number;
};

const hora = (iso: string) =>
  new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: "America/Mexico_City" });
const fecha = (iso: string) =>
  new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" });
const folio = (id: string) => id.slice(0, 8).toUpperCase();

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg bg-muted p-0.5 text-sm">
      {options.map(([k, label]) => (
        <button
          key={k}
          type="button"
          onClick={() => onChange(k)}
          className={cn(
            "h-8 cursor-pointer rounded-md px-3 font-medium",
            value === k ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Tile({ label, valor, sub, tono }: { label: string; valor: string; sub: string; tono?: "rojo" | "fuerte" }) {
  return (
    <div className={cn("flex-1 rounded-2xl border border-border bg-background px-4 py-3", tono === "fuerte" && "border-foreground/30")}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("text-2xl font-semibold tracking-tight tabular-nums", tono === "rojo" && "text-red-700 dark:text-red-400")}>{valor}</p>
      <p className="text-xs text-muted-foreground">{sub}</p>
    </div>
  );
}

export function MisVentasView({
  tab,
  periodo,
  dia,
  vendedor,
  veTodas,
  puedeDevolver,
  abrirId,
  notas,
  resumen,
  porVendedor,
  vendedores,
  customers,
  ticketTienda,
}: {
  tab: "mias" | "equipo";
  periodo: "hoy" | "mes";
  dia: "hoy" | "ayer";
  vendedor: string | null;
  veTodas: boolean;
  puedeDevolver: boolean;
  abrirId: string | null;
  notas: NotaFila[];
  resumen: Resumen;
  porVendedor: PorVendedor[];
  vendedores: { id: string; nombre: string }[];
  customers: PickerCustomer[];
  ticketTienda: TicketTienda;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [abierta, setAbierta] = useState<string | null>(abrirId);
  const nota = notas.find((n) => n.id === abierta) ?? null;

  function ir(cambios: Record<string, string | null>) {
    const sp = new URLSearchParams({ tab, periodo, dia, ...(veTodas && vendedor ? { vendedor } : {}) });
    for (const [k, v] of Object.entries(cambios)) v == null ? sp.delete(k) : sp.set(k, v);
    start(() => router.push(`/mis-ventas?${sp}`));
  }

  const equipo = tab === "equipo";
  const neto = resumen.vendidoCents - resumen.devCents;
  const quien = veTodas ? (vendedor ? (vendedores.find((v) => v.id === vendedor)?.nombre ?? "Vendedor") : "Todos") : null;

  return (
    <section className={cn("space-y-4 transition-opacity", pending && "opacity-60")}>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Ventas</h1>
        <Seg
          value={tab}
          options={[
            ["mias", veTodas ? "Por vendedor" : "Mis ventas"],
            ["equipo", "Del equipo"],
          ]}
          onChange={(t) => ir({ tab: t })}
        />
        <div className="ml-auto flex items-center gap-2">
          {veTodas && !equipo && (
            <select
              value={vendedor ?? ""}
              onChange={(e) => ir({ vendedor: e.target.value || null })}
              className="h-9 rounded-lg border border-border bg-background px-2 text-sm"
              aria-label="Vendedor"
            >
              <option value="">Todos los vendedores</option>
              {vendedores.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.nombre}
                </option>
              ))}
            </select>
          )}
          {equipo ? (
            <Seg value={dia} options={[["hoy", "Hoy"], ["ayer", "Ayer"]]} onChange={(d) => ir({ dia: d })} />
          ) : (
            <Seg value={periodo} options={[["hoy", "Hoy"], ["mes", "Este mes"]]} onChange={(p) => ir({ periodo: p })} />
          )}
        </div>
      </div>

      {equipo ? (
        <p className="text-sm text-muted-foreground">
          Notas de todos los vendedores {dia === "hoy" ? "de hoy" : "de ayer"}.{veTodas ? "" : " Los montos de tus compañeros no se muestran."}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile
              label={`Vendido ${periodo === "hoy" ? "hoy" : "este mes"}${quien ? ` · ${quien}` : ""}`}
              valor={formatMXN(resumen.vendidoCents)}
              sub={`Contado ${formatMXN(resumen.contadoCents)} · Crédito ${formatMXN(resumen.creditoCents)}`}
            />
            <Tile
              label="Devoluciones"
              valor={resumen.devCents ? `−${formatMXN(resumen.devCents)}` : formatMXN(0)}
              sub={`${resumen.devCount} ${resumen.devCount === 1 ? "devolución" : "devoluciones"}`}
              tono={resumen.devCents ? "rojo" : undefined}
            />
            <Tile label={veTodas ? "Neto" : "Neto (lo que te queda)"} valor={formatMXN(neto)} sub="Vendido − devoluciones" tono="fuerte" />
            <Tile
              label="Notas"
              valor={String(resumen.notas)}
              sub={`${resumen.notas - resumen.notasCredito} contado · ${resumen.notasCredito} crédito`}
            />
          </div>
          {porVendedor.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs text-muted-foreground uppercase">
                  <tr>
                    <th className="px-3 py-2 font-medium">Vendedor</th>
                    <th className="px-3 py-2 text-right font-medium">Notas</th>
                    <th className="px-3 py-2 text-right font-medium">Vendido</th>
                    <th className="px-3 py-2 text-right font-medium">Devol.</th>
                    <th className="px-3 py-2 text-right font-medium">Neto</th>
                  </tr>
                </thead>
                <tbody>
                  {porVendedor.map((v) => (
                    <tr key={v.id} onClick={() => ir({ vendedor: v.id })} className="cursor-pointer border-t border-border hover:bg-muted/40">
                      <td className="px-3 py-2.5 font-medium">{v.nombre}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{v.notas}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{formatMXN(v.vendido)}</td>
                      <td className="px-3 py-2.5 text-right text-red-700 tabular-nums dark:text-red-400">
                        {v.devoluciones ? `−${formatMXN(v.devoluciones)}` : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{formatMXN(v.vendido - v.devoluciones)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {notas.length === 0 ? (
        <EmptyState icon={Receipt} title="Sin notas" description={equipo ? "Nadie ha hecho notas en este día." : "Aún no hay notas en este periodo."} />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-background">
          {notas.map((n) => (
            <li key={n.id}>
              <button type="button" onClick={() => setAbierta(n.id)} className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-muted/40">
                <div className="w-16 shrink-0 text-xs text-muted-foreground">
                  <p className="font-mono text-foreground">{folio(n.id)}</p>
                  <p>{periodo === "mes" && !equipo ? fecha(n.created_at) : hora(n.created_at)}</p>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {(equipo || veTodas) && <span className="text-muted-foreground">{n.vendedor} · </span>}
                    {n.cliente}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {n.piezas[0] ? `${n.piezas[0].qty > 1 ? `${n.piezas[0].qty} × ` : ""}${n.piezas[0].nombre}` : "—"}
                    {n.piezas.length > 1 ? ` · +${n.piezas.length - 1}` : ""}
                    {n.entrega ? ` · ${n.entrega}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <div className="flex gap-1">
                    {n.devuelto_cents > 0 && (
                      <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-800 dark:bg-red-950/40 dark:text-red-300">
                        Devolución −{formatMXN(n.devuelto_cents)}
                      </span>
                    )}
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                        n.pendiente
                          ? "bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200"
                          : "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300",
                      )}
                    >
                      {n.credito ? (n.pendiente ? "Crédito · pendiente" : "Crédito · pagada") : "Contado"}
                    </span>
                  </div>
                  <span className="text-sm font-semibold tabular-nums">{n.total_cents == null ? "—" : formatMXN(n.total_cents)}</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}

      <PanelNotaVenta nota={nota} onClose={() => setAbierta(null)} puedeDevolver={puedeDevolver} customers={customers} ticketTienda={ticketTienda} />
    </section>
  );
}

function PanelNotaVenta({
  nota,
  onClose,
  puedeDevolver,
  customers,
  ticketTienda,
}: {
  nota: NotaFila | null;
  onClose: () => void;
  puedeDevolver: boolean;
  customers: PickerCustomer[];
  ticketTienda: TicketTienda;
}) {
  const [n, setN] = useState(nota);
  if (nota && nota !== n) setN(nota);
  const [devolviendo, setDevolviendo] = useState(false);
  const [garantia, setGarantia] = useState(false);
  const v = n?.venta ?? null;
  const bloqueado = devolviendo || garantia;

  return (
    <Drawer open={nota != null} onOpenChange={(o) => !o && !bloqueado && onClose()} swipeDirection="right" modal={!bloqueado}>
      <DrawerContent className="data-[swipe-direction=right]:w-[min(520px,100vw)]">
        {n && (
          <>
            <DrawerTitle className="sr-only">Nota de {n.cliente}</DrawerTitle>
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 sm:px-5">
              <Button variant="ghost" size="icon" onClick={onClose} aria-label="Cerrar panel">
                <ArrowRightToLine className="h-5 w-5" />
              </Button>
              <div className="flex-1" />
              {v && (
                <PrintTicketButtons
                  data={() => ({
                    folio: v.id,
                    fecha: v.created_at,
                    items: v.sale_items.map((it) => ({
                      nombre: it.products?.name ?? "Producto eliminado",
                      sku: it.products?.sku ?? null,
                      qty: it.qty,
                      precioUnit: it.unit_price_cents,
                      total: it.unit_price_cents * it.qty,
                    })),
                    total: v.total_cents,
                    metodoPago: n.pendiente ? null : v.payment_method,
                    cliente: v.customer_name,
                    pidio: v.pidio_telefono ? [v.pidio_nombre, v.pidio_telefono].filter(Boolean).join(" · ") : null,
                    tipo: n.credito ? "fiado" : "venta",
                    encabezado: ticketTienda.encabezado,
                    garantia: ticketTienda.garantia,
                    qr: v.qr_token ?? null,
                  })}
                />
              )}
              {v && !n.pendiente && (
                <Button variant="secondary" size="sm" className="h-9" onClick={() => setGarantia(true)}>
                  <ShieldCheck className="h-4 w-4" /> Garantía
                </Button>
              )}
              {v && !n.pendiente && puedeDevolver && (
                <Button variant="secondary" size="sm" className="h-9" onClick={() => setDevolviendo(true)}>
                  <Undo2 className="h-4 w-4" /> Devolución
                </Button>
              )}
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-5 sm:px-6">
              <div>
                <p className="text-lg font-semibold">
                  {folio(n.id)} · {n.cliente}
                </p>
                <p className="text-sm text-muted-foreground">
                  {n.mia ? "Tuya" : `De ${n.vendedor}`} · {n.credito ? "Crédito" : "Contado"} · {fecha(n.created_at)} {hora(n.created_at)}
                  {n.entrega ? ` · ${n.entrega}` : ""}
                </p>
              </div>
              <ul className="space-y-1.5 rounded-xl bg-muted/50 px-4 py-3 text-sm">
                {n.piezas.map((p, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="tabular-nums">{p.qty} ×</span>
                    <span className="min-w-0 flex-1">
                      {p.nombre}
                      {p.sku && <span className="block text-xs text-muted-foreground">{p.sku}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              {n.total_cents != null ? (
                <p className="flex justify-between text-sm font-semibold">
                  <span>Total</span>
                  <span className="tabular-nums">{formatMXN(n.total_cents)}</span>
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">Sin precios ni total: es nota de un compañero. Aquí ves qué piezas entregarle al cliente.</p>
              )}
              <OrigenVenta saleId={n.id} />
              {v && n.pendiente && (
                <Link href={`/fiados?fiado=${n.id}`} className="inline-flex h-10 items-center rounded-lg border border-border px-4 text-sm font-medium">
                  Abrir en Notas de crédito
                </Link>
              )}
            </div>
            {v && puedeDevolver && <DevolucionPanel open={devolviendo} venta={v} onClose={() => setDevolviendo(false)} />}
            {v && garantia && <GarantiaModal sale={v as unknown as SaleWithItems} customers={customers} onClose={() => setGarantia(false)} />}
          </>
        )}
      </DrawerContent>
    </Drawer>
  );
}
