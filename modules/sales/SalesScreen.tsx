"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useQueryState, parseAsString } from "nuqs";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import NumberFlow from "@number-flow/react";
import {
  Banknote,
  FileText,
  Loader2,
  Minus,
  Package,
  Plus,
  Printer,
  QrCode,
  Search,
  SearchX,
  ShoppingCart,
  Tag,
  Store,
  Trash2,
  Wallet,
  MapPin,
} from "lucide-react";
import { conDescuento, formatMXN } from "@/lib/money";
import { NOMBRE_TIPO, SIN_REGLAS, TIPOS_CON_PRECIO, precioCliente, precioEnTicket, type ReglasPrecio } from "@/modules/precios/reglas";
import { foto } from "@/lib/foto";
import { cn } from "@/lib/utils";
import type { PaymentMethodVenta, Product } from "@/lib/types";
import { imprimirTicketNavegador, type TicketData } from "@/lib/ticket";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BarraInferior } from "@/components/ui/barra-inferior";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { useConfirm } from "@/components/ui/use-confirm";
import { CustomerPicker, type PickerCustomer, type Persona } from "@/modules/customers/CustomerPicker";
import { ResumenClienteChip } from "@/modules/customers/ResumenClienteChip";
import { CompatPanel } from "@/modules/compat/CompatPanel";
import { buscarProductos, productosPorId, type CategoriaConteo } from "@/modules/inventory/buscar";
import { EscanerQR } from "@/modules/inventory/EscanerQR";
import { idDeCodigo } from "@/modules/inventory/qr";
import { saldoDeCliente } from "@/modules/garantias/cliente-actions";
import { misInventariosAjenos } from "@/modules/sucursales/actions";
import { crearCotizacion } from "@/modules/cotizaciones/actions";
import { AnotarDemanda } from "@/modules/demanda/AnotarDemanda";
import { nombreVehiculo } from "@/modules/vehiculos/VehiculoPicker";
import { Chip, ModoBusqueda, PanelVehiculo, useBusquedaVehiculo } from "@/modules/vehiculos/BusquedaVehiculo";
import type { PiezaVehiculo } from "@/modules/vehiculos/actions";
import { demandaReciente, type DemandaReciente } from "@/modules/demanda/actions";
import { guardarComprobante } from "./comprobantes";
import { asignarTerminalVenta } from "@/modules/config/terminales";
import { PaymentSheet, type Comprobante } from "./PaymentSheet";
import { ApartarPanel } from "./ApartarPanel";
import { piezaParaPedido, type PiezaPedido } from "./bajo-pedido";
import { PiezaFueraPanel } from "./PiezaFueraPanel";
import type { PiezaFueraResult } from "./pieza-fuera";
import { ReciboImpreso } from "./ReciboImpreso";
import { ProductoSheet } from "./ProductoSheet";
import { agruparPorSku, almacenesDe, siguienteFila } from "./agrupar";
import { piezaDeTexto } from "./enter";
import { CategoriaSheet } from "./CategoriaSheet";
import { useLongPress } from "./useLongPress";
import type { PrecioBase } from "./pos-prefs";
import { registerSale, registerLoan, ventaEntrega, ventaPidio, type EntregaVenta, type PagoSplit } from "./actions";
import { EntregaPicker } from "./EntregaPicker";
import { PrecioTicket } from "./PrecioTicket";
import { CompraPanel, PedidosDeVenta, type GrupoCompra } from "./CompraPanel";
import { liberarCreditoHoy, pedirLiberacion } from "@/modules/customers/actions";
import { solicitarAutorizacion, cancelarAutorizacion } from "@/modules/credito/actions";
import { unwrap } from "@/lib/errors";
import { Modal } from "@/components/ui/modal";

export type SalesProduct = Pick<
  Product,
  "id" | "sku" | "name" | "brand" | "size" | "category" | "price_cents" | "quantity"
> & {
  inventory_id?: string;
  inventory_name?: string | null;
  /** The sucursal that inventory belongs to; the card says it so a phone
   *  answers "¿lo tengo en Panorama?" without opening the product. */
  sucursal_name?: string | null;
  /** Set when this stock sits at another sucursal: shown, not sellable here. */
  sucursal_ajena?: string | null;
  image_url?: string | null;
  /** Absent, or 0, for a reader who may not see costs — the server strips it. */
  cost_cents?: number;
  etiqueta?: string | null;
};

export type PosCustomer = PickerCustomer & {
  descuento_pct?: number | null;
  tipo?: string | null;
  /** The ficha's address, offered for an envío a domicilio (Ruli). */
  direccion?: string | null;
};

const GRID_LIMIT = 30;
const CHIPS = 12;
// The open sale survives a refresh — including the one a deploy forces
// mid-sale. Per device: the counter laptop and a phone are different tills.
const LS_VENTA = "pos_venta_v1";
const LS_ULTIMA = "pos_ultima_venta_v1";
const DESCUENTOS = [5, 10, 15, 20];

type Guardado = {
  cart: Record<string, number>;
  customerId: string | null;
  personaTel?: string | null;
  mode: "venta" | "prestamo";
  note: string;
  descManual: number | null;
  subidos?: Record<string, number>;
};
type Ultima = { ticket: TicketData };

function leer<T>(k: string): T | null {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}
function escribir(k: string, v: unknown) {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(v));
  } catch {
    // Private mode / blocked storage: the sale still works, it just won't
    // survive a refresh.
  }
}

export function Thumb({ src, alt, className }: { src?: string | null; alt: string; className?: string }) {
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={foto(src, 256)} alt={alt} loading="lazy" className={cn("h-full w-full object-contain", className)} />
    );
  }
  return (
    <span className="flex h-full w-full items-center justify-center bg-slate-100 text-slate-400">
      <Package className="h-7 w-7" />
    </span>
  );
}

// Photo-first card: the + adds, the card body adds too (or opens the detail,
// per the shop's setting), and holding it always opens the detail.
function ProductCard({
  p,
  inCart,
  onAdd,
  onVerDetalle,
  precioBase,
  clickAbreDetalle,
  compat = null,
  almacen = [],
}: {
  p: SalesProduct;
  inCart: number;
  onAdd: () => void;
  onVerDetalle: () => void;
  precioBase: PrecioBase;
  clickAbreDetalle: boolean;
  /** "Versa 2012–2017": which car this piece matched. */
  compat?: string | null;
  /** Where the pieces sit: ["Cedis Leon"], or ["Mostrador 6", "Guadalajara 100"]. */
  almacen?: string[];
}) {
  const soldOut = p.quantity === 0;
  const maxed = inCart >= p.quantity;
  const { handlers, consumioElTap } = useLongPress(onVerDetalle);
  const alCosto = precioBase === "costo";
  const importe = alCosto ? (p.cost_cents ?? 0) : p.price_cents;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => {
        if (consumioElTap()) return;
        // A piece at zero has nothing to add: the sheet is where it can be
        // written down as asked-for, so the tap goes there.
        if (clickAbreDetalle || soldOut) return onVerDetalle();
        if (!maxed) onAdd();
      }}
      onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onAdd()}
      {...handlers}
      style={{ WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none" }}
      className={cn(
        // Always a light card, even on the dark theme: product photos come on
        // white, and a white photo only melts into a light card.
        "group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-white text-left text-slate-900 shadow-xs transition-[border-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        inCart ? "border-slate-900" : "border-slate-200 hover:border-slate-400 hover:shadow-card dark:border-white/10",
        soldOut && "opacity-60",
      )}
    >
      {inCart > 0 && (
        <span className="absolute top-1.5 left-1.5 z-10 flex h-5 min-w-5 items-center justify-center rounded-full bg-slate-900 px-1 text-[11px] font-semibold text-white tabular-nums">
          {inCart}
        </span>
      )}
      {/* Full-bleed photo: it fills the whole stage and multiplies onto the
          card, so its white background IS the card and nothing reads as a
          pasted box. */}
      <div className="relative aspect-square overflow-hidden">
        <Thumb src={p.image_url} alt={p.name} className="object-cover mix-blend-multiply transition-transform duration-300 group-hover:scale-105" />
        {/* Overlay on the photo only: clear at the top, the foot's grey at the
            bottom, so the photo dissolves into the foot with no seam. */}
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-linear-to-b from-transparent via-transparent via-30% to-slate-200" />
        {soldOut ? (
          <span className="absolute inset-x-0 bottom-0 z-10 bg-red-600/90 text-center text-[10px] font-semibold text-white">Agotado</span>
        ) : (
          !maxed && (
            <button
              type="button"
              aria-label={`Agregar ${p.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onAdd();
              }}
              className="absolute right-1.5 bottom-1.5 z-10 flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground shadow-pop transition-transform active:scale-95 group-hover:scale-105"
            >
              <Plus className="h-4 w-4" />
            </button>
          )
        )}
      </div>
      {/* Two groups, not five stacked lines: what the part is at the top, what
          it costs and where it sits pinned to the foot — so a row of cards
          lines its prices up no matter how long the names run. */}
      <div className="relative flex flex-1 flex-col bg-slate-200 px-2.5 pt-2 pb-2.5">
        <div className="space-y-0.5">
          <p className="flex items-center justify-between gap-1 font-mono text-[10px] leading-none font-semibold tracking-wide text-slate-500 uppercase">
            <span className="truncate">{p.sku}</span>
            {p.sucursal_ajena && (
              <span className="shrink-0 rounded-sm bg-amber-100 px-1 py-0.5 font-sans text-[10px] font-semibold normal-case text-amber-800">
                En {p.sucursal_ajena}
              </span>
            )}
          </p>
          <p className="line-clamp-3 pt-0.5 text-[13px] leading-snug font-bold text-slate-900" title={p.name}>{p.name}</p>
          {(p.category || compat) && (
            <p className="truncate text-[11px] leading-tight text-slate-500">
              {p.category && <span className="capitalize">{p.category}</span>}
              {p.category && compat ? " · " : ""}
              {compat && <span className="font-medium text-emerald-700">{compat}</span>}
            </p>
          )}
        </div>
        <div className="mt-auto space-y-2 pt-2.5">
          {almacen.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <MapPin className="h-3 w-3 shrink-0 text-slate-400" />
              {almacen.map((a) => (
                <span key={a} className="rounded-sm bg-white/70 px-1 py-px text-[10px] leading-tight font-medium text-slate-700">
                  {a}
                </span>
              ))}
            </div>
          )}
          <div className="flex items-baseline justify-between gap-1 border-t border-slate-300/70 pt-2">
            {importe ? (
              <span className={cn("text-[15px] font-bold tabular-nums tracking-tight text-slate-900", alCosto && "text-amber-700")}>
                {alCosto && <span className="mr-1 text-[10px] font-medium uppercase">costo</span>}
                {formatMXN(importe).replace(".00", "")}
              </span>
            ) : (
              <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                Sin precio
              </span>
            )}
            <span
              className={cn(
                "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums",
                p.quantity <= 3 && !soldOut ? "bg-amber-100 text-amber-800" : "bg-white/80 text-slate-600",
              )}
            >
              {soldOut ? "—" : `${p.quantity} disp.`}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

// Compact row — the AI "compatible models" fallback list.
function ProductRow({ p, inCart, onAdd }: { p: SalesProduct; inCart: number; onAdd: () => void }) {
  const off = p.quantity === 0 || inCart >= p.quantity;
  return (
    <button
      type="button"
      onClick={onAdd}
      disabled={off}
      className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-border bg-background p-2.5 text-left hover:bg-muted/40 disabled:cursor-default disabled:opacity-60"
    >
      <span className="h-10 w-10 shrink-0 overflow-hidden rounded-lg">
        <Thumb src={p.image_url} alt={p.name} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{p.name}</span>
        <span className="block truncate font-mono text-xs text-muted-foreground uppercase">{p.sku}</span>
      </span>
      <span className="shrink-0 text-sm font-semibold tabular-nums">{p.price_cents ? formatMXN(p.price_cents) : "Sin precio"}</span>
      <Plus className="h-4 w-4 shrink-0" />
    </button>
  );
}


export function SalesScreen({
  products,
  categorias,
  customers,
  verCostos,
  precioBase,
  fiadoExigeCliente,
  clickAbreDetalle,
  comprobanteObligatorio = false,
  inventariosAjenos: inventariosAjenosProp = {},
  inventariosConsulta = {},
  esAdmin = false,
  puedeLiberar = false,
  pideAutorizacion = false,
  puedeCotizar = false,
  garantia = null,
  encabezado = null,
  porVehiculo = false,
  piezaFuera = false,
  inventarios = {},
  reglas = SIN_REGLAS,
  pideEntrega = false,
  apartar = true,
  compraFuera = false,
  precioVendedor = false,
}: {
  /** Ruli: sellers give a discount up to Taller's %, and anyone at the till
   *  can raise a piece's price for this ticket. The RPC enforces both. */
  precioVendedor?: boolean;
  /** Ruli: what isn't in Mostrador is bought from a supplier as it is sold. */
  compraFuera?: boolean;
  /** Layaway with an advance ("Apartar"). Ruli turned it off. */
  apartar?: boolean;
  /** Ruli: every sale and note says presencial or a domicilio. */
  pideEntrega?: boolean;
  /** Prices by customer type (Ruli). */
  reglas?: ReglasPrecio;
  /** First page of the catalog, rendered before any search runs. */
  products: SalesProduct[];
  categorias: CategoriaConteo[];
  customers: PosCustomer[];
  verCostos: boolean;
  precioBase: PrecioBase;
  /** Ruli demands a registered debtor; Fiable lets a walk-in owe with a note. */
  fiadoExigeCliente: boolean;
  clickAbreDetalle: boolean;
  comprobanteObligatorio?: boolean;
  /** inventory_id -> sucursal where that stock sits: visible, not sellable here. */
  inventariosAjenos?: Record<string, string>;
  /** inventory_id -> name of a supplier's solo-consulta inventory: sold bajo pedido. */
  inventariosConsulta?: Record<string, string>;
  /** Gives any manual discount; the RPC enforces it too. */
  esAdmin?: boolean;
  /** Dueño or encargado: releases a blocked customer's credit right here. */
  puedeLiberar?: boolean;
  /** Ruli seller: a blocked note asks the dueños/encargados and waits live. */
  pideAutorizacion?: boolean;
  puedeCotizar?: boolean;
  /** Warranty terms printed on every ticket (Configuración → Tienda). */
  garantia?: string | null;
  /** Ticket header lines (Configuración → Tienda). */
  encabezado?: string[] | null;
  /** This shop sells parts by car (Ruli): offer the vehicle search. */
  porVehiculo?: boolean;
  /** inventory_id -> name, sucursal and age order (oldest first: the counter's own stock). */
  inventarios?: Record<string, { name: string; sucursal: string | null; orden: number }>;
  /** Shop setting: offer buying a part next door with drawer cash. */
  piezaFuera?: boolean;
}) {
  const router = useRouter();
  const [confirmar, confirmDialog] = useConfirm();
  const mostrador = useMemo(() => customers.find((c) => c.is_system) ?? customers[0], [customers]);
  const [query, setQuery] = useQueryState("q", parseAsString.withDefault("").withOptions({ history: "replace" }));
  const [categoria, setCategoria] = useState<string | null>(null);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [mode, setMode] = useState<"venta" | "prestamo">("venta");
  /** Why the credit note was refused (credit blocked / overdue / limit). */
  const [bloqueo, setBloqueo] = useState<string | null>(null);
  const [enBloqueo, startBloqueo] = useTransition();
  /** The live request while a dueño/encargado decides. */
  const [aut, setAut] = useState<{ id: string; estado: "pendiente" | "rechazada"; por?: string | null } | null>(null);
  /** Accepted request to send with the next submit (used once). */
  const autAceptada = useRef<string | null>(null);
  const [customer, setCustomer] = useState<PosCustomer>(mostrador);
  // The number inside the customer this sale is made out to (Ruli).
  const [persona, setPersona] = useState<Persona | null>(null);
  const [note, setNote] = useState("");
  const [entrega, setEntrega] = useState<EntregaVenta>({ entrega: "presencial" });
  // inventory_id -> who its pieces are bought from in this sale.
  const [proveedorDe, setProveedorDe] = useState<Record<string, string>>({});
  const [compraOpen, setCompraOpen] = useState(false);
  // "Importe": cash guarantee left with a credit note. Pesos as typed.
  const [importe, setImporte] = useState("");
  const [descManual, setDescManual] = useState<number | null>(null);
  const [editDesc, setEditDesc] = useState(false);
  // product_id -> higher price typed for this ticket (cents).
  const [subidos, setSubidos] = useState<Record<string, number>>({});
  const [editPrecio, setEditPrecio] = useState<string | null>(null);
  const puedeDescuento = esAdmin || precioVendedor;
  const topeDesc = esAdmin ? 100 : (reglas.pct.taller ?? 0);
  const [descPasado, setDescPasado] = useState(false);
  // `previo`: the part this one was opened from (a conversión), to go back to.
  type Detalle = { p: SalesProduct; filas: SalesProduct[]; previo?: Detalle | null };
  const [detalle, setDetalle] = useState<Detalle | null>(null);
  const [saldo, setSaldo] = useState(0);
  const [catsAbiertas, setCatsAbiertas] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [apartarOpen, setApartarOpen] = useState(false);
  const [pedido, setPedido] = useState<PiezaPedido | null>(null);
  const [piezaFueraOpen, setPiezaFueraOpen] = useState(false);
  const [carritoOpen, setCarritoOpen] = useState(false);
  const [escaneando, setEscaneando] = useState(false);
  // "Lo piden y no lo tenemos": what the empty search becomes.
  const [anotar, setAnotar] = useState<{ texto: string; productId: string | null } | null>(null);
  // Search by car: the counter's first question at Ruli.
  const [modo, setModo] = useState<"texto" | "vehiculo">("texto");
  const [pedidosPrevios, setPedidosPrevios] = useState<DemandaReciente[]>([]);
  const [recibo, setRecibo] = useState<{ ticket: TicketData; usoSaldo: number; saldoRestante: number; conCompra: boolean } | null>(null);
  const [ultima, setUltima] = useState<Ultima | null>(null);
  const [restaurado, setRestaurado] = useState(false);
  const [pending, startTransition] = useTransition();
  const [cotizando, startCotizar] = useTransition();
  const buscador = useRef<HTMLInputElement>(null);

  const chips = useMemo(() => {
    const orden = [...categorias].sort((a, b) => b.productos - a.productos || a.categoria.localeCompare(b.categoria, "es"));
    const top = orden.slice(0, CHIPS);
    if (categoria && !top.some((c) => c.categoria === categoria)) {
      const elegida = orden.find((c) => c.categoria === categoria);
      if (elegida) return [elegida, ...top.slice(0, CHIPS - 1)];
    }
    return top;
  }, [categorias, categoria]);

  // LIVE branch-block map: the counter laptop keeps this page open for days,
  // and yesterday's map was refusing today's counter.
  const [inventariosAjenos, setInventariosAjenos] = useState(inventariosAjenosProp);
  useEffect(() => {
    let on = true;
    const refrescar = () => misInventariosAjenos().then((m) => on && setInventariosAjenos(m)).catch(() => undefined);
    refrescar();
    const onFocus = () => document.visibilityState === "visible" && refrescar();
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    return () => {
      on = false;
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const marcarAjenos = useCallback(
    (ps: SalesProduct[]) => ps.map((p) => ({ ...p, sucursal_ajena: inventariosAjenos[p.inventory_id ?? ""] ?? null })),
    [inventariosAjenos],
  );
  const [results, setResults] = useState<SalesProduct[]>(() => marcarAjenos(products));
  const [buscando, setBuscando] = useState(false);

  // Every product the register has shown this session: the cart holds ids and
  // results are only a page of the catalog.
  const [conocidos, setConocidos] = useState<Record<string, SalesProduct>>(() =>
    Object.fromEntries(products.map((p) => [p.id, p])),
  );
  const recordar = useCallback((ps: SalesProduct[]) => {
    setConocidos((prev) => {
      const next = { ...prev };
      for (const p of ps) next[p.id] = p;
      return next;
    });
  }, []);

  // ---- Restore the open sale (once), re-reading stock and price fresh.
  useEffect(() => {
    const g = leer<Guardado>(LS_VENTA);
    setUltima(leer<Ultima>(LS_ULTIMA));
    if (!g || !Object.keys(g.cart ?? {}).length) {
      setRestaurado(true);
      return;
    }
    productosPorId(Object.keys(g.cart))
      .then((ps) => {
        recordar(ps as SalesProduct[]);
        const stock = new Map(ps.map((p) => [p.id, p.quantity]));
        const limpio: Record<string, number> = {};
        for (const [id, q] of Object.entries(g.cart)) {
          const n = Math.min(q, stock.get(id) ?? 0);
          if (n > 0) limpio[id] = n;
        }
        setCart(limpio);
        setMode(g.mode ?? "venta");
        setNote(g.note ?? "");
        if (puedeDescuento && (g.descManual ?? 0) <= topeDesc) setDescManual(g.descManual ?? null);
        if (precioVendedor) setSubidos(g.subidos ?? {});
        const c = customers.find((x) => x.id === g.customerId);
        if (c) {
          setCustomer(c);
          setPersona(c.telefonos?.find((t) => t.telefono === g.personaTel) ?? (c.telefonos?.length === 1 ? c.telefonos[0] : null));
        }
        if (Object.keys(limpio).length) toast("Se recuperó la venta que estaba en curso");
      })
      .catch(() => undefined)
      .finally(() => setRestaurado(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!restaurado) return;
    const vacia = !Object.keys(cart).length;
    escribir(LS_VENTA, vacia ? null : ({ cart, customerId: customer.id, personaTel: persona?.telefono ?? null, mode, note, descManual, subidos } satisfies Guardado));
  }, [restaurado, cart, customer.id, persona, mode, note, descManual, subidos]);

  // ---- Search runs in the database, debounced.
  useEffect(() => {
    let cancelado = false;
    setBuscando(true);
    const t = setTimeout(async () => {
      try {
        const rows = (await buscarProductos({ query, categoria, limit: GRID_LIMIT })) as SalesProduct[];
        if (cancelado) return;
        setResults(marcarAjenos(rows));
        recordar(rows);
      } catch {
        if (!cancelado) setResults([]);
      } finally {
        if (!cancelado) setBuscando(false);
      }
    }, 180);
    return () => {
      cancelado = true;
      clearTimeout(t);
    };
    // A router.refresh() after a sale hands down a new `products`: the cue to
    // re-read stock on the cards.
  }, [query, categoria, recordar, products, marcarAjenos]);

  // A search that found nothing may already have been asked for before: the
  // counter should see that before deciding whether to write it down again.
  useEffect(() => {
    if (buscando || results.length > 0 || query.trim().length < 2) {
      setPedidosPrevios([]);
      return;
    }
    let vivo = true;
    demandaReciente(query)
      .then((r) => vivo && setPedidosPrevios(r))
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, [query, results.length, buscando]);

  // The car decides the results while it is set; the text search is untouched
  // behind it, so switching back finds what was already there.
  const alCargarVeh = useCallback(
    (rows: PiezaVehiculo[]) =>
      recordar(
        rows.map((r) => ({
          id: r.id,
          inventory_id: r.inventory_id,
          sku: r.sku,
          name: r.name,
          brand: null,
          size: null,
          category: r.familia_nombre,
          price_cents: r.price_cents,
          cost_cents: r.cost_cents,
          quantity: r.quantity,
          image_url: r.image_url,
        })) as SalesProduct[],
      ),
    [recordar],
  );
  const veh = useBusquedaVehiculo({ alCargar: alCargarVeh, refrescar: products });
  const { vehiculo, visibles: piezasVisibles, cargando: cargandoVeh, textoFamilia } = veh;

  // A vehicle row is a product row: the cart, the sheet and the card all read
  // the same shape they already know.
  const comoProducto = useCallback(
    (p: PiezaVehiculo): SalesProduct => ({
      id: p.id,
      inventory_id: p.inventory_id,
      sku: p.sku,
      name: p.name,
      brand: null,
      size: null,
      category: p.familia_nombre,
      price_cents: p.price_cents,
      cost_cents: p.cost_cents,
      quantity: p.quantity,
      image_url: p.image_url,
      inventory_name: inventarios[p.inventory_id]?.name ?? null,
      sucursal_name: inventarios[p.inventory_id]?.sucursal ?? null,
      sucursal_ajena: inventariosAjenos[p.inventory_id] ?? null,
    }),
    [inventariosAjenos, inventarios],
  );

  // One part, one card: the same number in Mostrador and in Guadalajara is one
  // piece stocked in two places, not two pieces. The card leads with the row
  // the counter can sell first; the sheet breaks the stock down per almacén.
  const vendible = useCallback(
    (p: SalesProduct) => !inventariosAjenos[p.inventory_id ?? ""] && !inventariosConsulta[p.inventory_id ?? ""],
    [inventariosAjenos, inventariosConsulta],
  );
  const agrupar = useCallback(
    (ps: SalesProduct[]) => agruparPorSku(ps, vendible, (id) => inventarios[id]?.orden ?? 999),
    [vendible, inventarios],
  );
  const piezasEnCarrito = (filas: SalesProduct[]) => filas.reduce((n, f) => n + (cart[f.id] ?? 0), 0);
  // The card's +: the first sellable row with room left, so selling past the
  // counter's 17 moves on to Guadalajara's instead of stopping.
  const siguiente = (filas: SalesProduct[]) => siguienteFila(filas, cart, vendible);
  const comoTarjeta = (filas: SalesProduct[]): SalesProduct =>
    filas.length === 1 ? filas[0] : { ...filas[0], quantity: filas.reduce((n, f) => n + f.quantity, 0) };

  const buscarCompat = useCallback(
    async (modelo: string) => {
      const rows = (await buscarProductos({ query: modelo, limit: 4 })) as SalesProduct[];
      recordar(rows);
      return rows;
    },
    [recordar],
  );

  // ---- The sale's numbers.
  // Same rule as the database: manual > the customer's own % > their type
  // (pinned price per piece, else the type's %).
  const pctCliente = customer.is_system ? 0 : Number(customer.descuento_pct) || 0;
  const tipo = !customer.is_system && pctCliente === 0 && (TIPOS_CON_PRECIO as readonly string[]).includes(customer.tipo ?? "")
    ? (customer.tipo as (typeof TIPOS_CON_PRECIO)[number])
    : null;
  const pct = descManual ?? (tipo ? (reglas.pct[tipo] ?? 0) : pctCliente);
  const normal = (productId: string, lista: number) =>
    descManual != null ? conDescuento(lista, descManual) : precioCliente(lista, productId, customer, reglas);
  // A raised price is charged as typed: no discount on top of it.
  const unit = (productId: string, lista: number) => precioEnTicket(normal(productId, lista), lista, subidos[productId]);
  const esSubido = (p: SalesProduct) => unit(p.id, p.price_cents) !== normal(p.id, p.price_cents);
  const lines = Object.entries(cart)
    .map(([id, qty]) => ({ product: conocidos[id], qty }))
    .filter((l) => l.product);
  // Before discounts; a raised line counts at its raised price.
  const subtotal = lines.reduce((s, l) => s + (esSubido(l.product) ? unit(l.product.id, l.product.price_cents) : l.product.price_cents) * l.qty, 0);
  const haySubidos = lines.some((l) => esSubido(l.product));
  const total = lines.reduce((s, l) => s + unit(l.product.id, l.product.price_cents) * l.qty, 0);
  const count = lines.reduce((s, l) => s + l.qty, 0);
  // The counter's own almacén is the oldest; anything else gets bought.
  const seCompra = (p: SalesProduct) => compraFuera && !!p.inventory_id && (inventarios[p.inventory_id]?.orden ?? 0) > 0;
  const porComprar: GrupoCompra[] = [];
  for (const l of lines) {
    if (!seCompra(l.product)) continue;
    const inventoryId = l.product.inventory_id!;
    let g = porComprar.find((x) => x.inventoryId === inventoryId);
    if (!g) porComprar.push((g = { inventoryId, almacen: inventarios[inventoryId].name, piezas: [] }));
    g.piezas.push({ nombre: l.product.name, qty: l.qty });
  }
  const piezasPorComprar = porComprar.reduce((s, g) => s + g.piezas.reduce((k, p) => k + p.qty, 0), 0);
  const elegirProveedor = useCallback((inv: string, prov: string) => setProveedorDe((m) => ({ ...m, [inv]: prov })), []);
  // Whether the customer's own pricing lowers anything (offered as a chip).
  const autoBaja = pctCliente > 0 || (tipo != null && ((reglas.pct[tipo] ?? 0) > 0 || Object.keys(reglas.fijos).some((k) => k.endsWith(`:${tipo}`))));
  const origen: "manual" | "cliente" | "tipo" | null =
    descManual != null ? (descManual > 0 && total < subtotal ? "manual" : null) : total < subtotal ? (tipo ? "tipo" : "cliente") : null;
  const etiquetaDesc =
    origen === "manual"
      ? `Descuento especial · ${pct}%`
      : origen === "tipo"
        ? `Precio de ${NOMBRE_TIPO[tipo!]}${pct > 0 ? ` · ${pct}%` : ""}`
        : `Descuento del cliente · ${pct}%`;

  function add(p: SalesProduct) {
    if (inventariosConsulta[p.inventory_id ?? ""]) {
      void pedirBajoPedido(p);
      return false;
    }
    const ajena = inventariosAjenos[p.inventory_id ?? ""];
    if (ajena) {
      toast.error(`${p.name} está en ${ajena}. Ofrécelo y mándalo traer.`);
      return false;
    }
    if (!p.price_cents) {
      toast.error(`${p.name} no tiene precio. Asígnalo en Inventario.`);
      return false;
    }
    if ((cart[p.id] ?? 0) >= p.quantity) {
      toast.error(p.quantity ? `Solo hay ${p.quantity} de ${p.name}` : `${p.name} está agotado`);
      return false;
    }
    recordar([p]);
    setCart((c) => ({ ...c, [p.id]: Math.min((c[p.id] ?? 0) + 1, p.quantity) }));
    return true;
  }
  async function pedirBajoPedido(p: SalesProduct) {
    const t = toast.loading(`Preparando el pedido de ${p.name}…`);
    const r = await piezaParaPedido(p.id);
    toast.dismiss(t);
    if (!r.ok) return void toast.error(r.error);
    setPedido(r.data);
  }

  function ponerDesc(v: number | null) {
    setDescManual(v);
    setDescPasado(false);
  }
  function ponerSubido(id: string, cents: number | null) {
    setSubidos(({ [id]: _antes, ...resto }) => (cents == null ? resto : { ...resto, [id]: cents }));
    setEditPrecio(null);
  }

  function setQty(id: string, qty: number) {
    // Gone from the cart, gone its price: adding it again starts clean.
    if (qty <= 0) ponerSubido(id, null);
    setCart((c) => {
      const next = Math.max(0, Math.min(qty, conocidos[id]?.quantity ?? 0));
      if (next === 0) {
        const { [id]: _omit, ...rest } = c;
        return rest;
      }
      return { ...c, [id]: next };
    });
  }

  function limpiar() {
    setCart({});
    setCustomer(mostrador);
    setPersona(null);
    setEntrega({ entrega: "presencial" });
    setProveedorDe({});
    setNote("");
    setImporte("");
    setDescManual(null);
    setEditDesc(false);
    setDescPasado(false);
    setSubidos({});
    setEditPrecio(null);
    setMode("venta");
  }
  async function pedirLimpiar() {
    if (!lines.length) return;
    const ok = await confirmar({ title: "¿Vaciar la venta?", description: `Se quitan ${count} piezas del carrito.`, confirmLabel: "Vaciar", tone: "danger" });
    if (ok) {
      limpiar();
      setCarritoOpen(false);
    }
  }

  // Enter in the search (or a USB scanner, which types the code + Enter): a
  // label link adds that product; anything else adds the exact SKU, or the top
  // hit, from the counter's stock first (enter.ts).
  //
  // The same text while its lookup runs is an impatient second Enter, not a
  // second piece.
  const agregando = useRef(new Set<string>());
  async function agregarDeTexto(texto: string) {
    const t = texto.trim();
    if (!t || agregando.current.has(t)) return;
    agregando.current.add(t);
    try {
      const id = idDeCodigo(t);
      let p: SalesProduct | undefined;
      if (id) {
        p = ((await productosPorId([id])) as SalesProduct[])[0];
        if (!p) return void toast.error("Esa etiqueta no es de un producto de esta tienda");
      } else {
        const r = await piezaDeTexto(t);
        if (!r) return void toast.error(`Nada coincide con “${t}”`);
        if (r.marcas) return void toast.info(`${t} es de varias marcas: ${r.marcas.join(", ")}. Escoge cuál.`);
        // Counter first; past its stock, the next almacén that can sell it.
        p = siguiente(agrupar(r.filas)[0]);
      }
      if (add(p)) {
        toast.success(`Agregado · ${p.name}${p.inventory_name ? ` · ${p.inventory_name}` : ""}`, { duration: 1500 });
        // Only if nobody has typed the next part meanwhile.
        setQuery((q) => (q.trim() === t ? "" : q));
      }
    } catch {
      toast.error("No se pudo buscar. Intenta de nuevo.");
    } finally {
      agregando.current.delete(t);
    }
  }

  // The camera scanner keeps reading until closed; the same label twice within
  // two seconds is one read, not two pieces.
  const ultimoEscaneo = useRef<{ texto: string; t: number } | null>(null);
  const [escKey, setEscKey] = useState(0);
  // Stable: the scanner restarts its camera whenever this identity changes.
  const cerrarEscaner = useCallback(() => setEscaneando(false), []);
  async function alEscanear(texto: string) {
    const ahora = Date.now();
    const u = ultimoEscaneo.current;
    ultimoEscaneo.current = { texto, t: ahora };
    if (!(u && u.texto === texto && ahora - u.t < 2000)) await agregarDeTexto(texto);
    setTimeout(() => setEscKey((k) => k + 1), 900);
  }

  // Credit rules — the database is the actual guard; this says why the
  // button is grey before anyone presses it.
  const aMostrador = mode === "prestamo" && customer.is_system;
  const faltaCliente = aMostrador && fiadoExigeCliente;
  const faltaNota = aMostrador && !fiadoExigeCliente && note.trim().length < 5;
  const importeCents = mode === "prestamo" && importe.trim() ? Math.round(Number(importe.replace(",", ".")) * 100) : 0;
  const importeInvalido = importe.trim() !== "" && (!Number.isFinite(importeCents) || importeCents <= 0);
  const importeCorto = importeCents > 0 && importeCents < total;
  // A customer with several numbers: the sale needs to say which one ordered.
  const variosNumeros = (customer.telefonos?.length ?? 0) > 1;
  const faltaPersona = variosNumeros && !persona;
  const faltaDireccion = pideEntrega && entrega.entrega === "domicilio" && !(entrega.direccion ?? "").trim();
  const canSubmit = lines.length > 0 && !faltaCliente && !faltaPersona && !faltaDireccion && !faltaNota && !importeInvalido && !importeCorto && !pending;

  useEffect(() => {
    setSaldo(0);
    if (customer.is_system) return;
    let cancelado = false;
    saldoDeCliente(customer.id)
      .then((c) => !cancelado && setSaldo(c))
      .catch(() => {});
    return () => {
      cancelado = true;
    };
  }, [customer.id, customer.is_system]);

  const itemsVenta = () =>
    lines.map((l) => ({
      product_id: l.product.id,
      qty: l.qty,
      ...(seCompra(l.product) ? { proveedor_id: proveedorDe[l.product.inventory_id!] } : {}),
      ...(esSubido(l.product) ? { precio_cents: unit(l.product.id, l.product.price_cents) } : {}),
    }));

  function submit(metodo?: PaymentMethodVenta, pagos?: PagoSplit[], comprobante?: Comprobante, terminalId?: string | null) {
    if (!canSubmit) return;
    const items = itemsVenta();
    const conCompra = porComprar.length > 0;
    const esFiado = mode === "prestamo";
    const pm: PaymentMethodVenta = metodo ?? "efectivo";
    const manual = descManual;
    // Snapshot now — the cart is cleared before anyone taps "Imprimir".
    const ticketBase = {
      items: lines.map((l) => {
        const u = unit(l.product.id, l.product.price_cents);
        return { nombre: l.product.name, sku: l.product.sku, qty: l.qty, precioUnit: u, total: u * l.qty };
      }),
      total,
      metodoPago: esFiado ? null : pm,
      // Always named, Mostrador included: the ticket is the customer's copy
      // and it should say who it was made out to.
      cliente: customer.nombre,
      pidio: variosNumeros && persona ? [persona.nombre, persona.telefono].filter(Boolean).join(" · ") : null,
      tipo: (esFiado ? "fiado" : "venta") as TicketData["tipo"],
      descuento: origen ? { subtotal, etiqueta: etiquetaDesc } : null,
      garantia,
      encabezado,
    };

    // One number only: the customer already says who it is.
    const pidio = variosNumeros && persona ? persona.telefono : null;
    const entregaUsada = { ...entrega, cobra: esFiado && entrega.entrega === "domicilio" && !!entrega.cobra };
    const autorizacionUsada = autAceptada.current;
    autAceptada.current = null;
    startTransition(async () => {
      try {
        const { saleId } = esFiado
          ? unwrap(await registerLoan(items, customer.is_system ? null : customer.id, note, manual, importeCents || null, autorizacionUsada))
          : await registerSale(items, pm, customer.id, pagos, manual);

        if (pidio) {
          const rp = await ventaPidio(saleId, pidio);
          if (!rp.ok) toast.error(`Venta ok, pero no se guardó quién pidió: ${rp.error}`);
        }
        let qr: string | null = null;
        if (pideEntrega) {
          const re = await ventaEntrega(saleId, entregaUsada);
          if (!re.ok) toast.error(`Venta ok, pero no se guardó la entrega: ${re.error}`);
          else qr = re.data.qr;
        }
        // Transfer proof rides AFTER the sale: its failure downgrades a toast,
        // never the charge.
        if (comprobante && !esFiado) {
          let form: FormData | undefined;
          if (comprobante.foto) {
            form = new FormData();
            form.append("file", comprobante.foto);
          }
          const rc = await guardarComprobante(saleId, comprobante.referencia, form, comprobante.cuentaId);
          if (!rc.ok) toast.error(`Venta ok, pero el comprobante no se guardó: ${rc.error}`);
        }
        // Same for the card terminal: recorded after the charge, never undoing it.
        if (terminalId && !esFiado) {
          const rt = await asignarTerminalVenta(saleId, terminalId);
          if (!rt.ok) toast.error(`Venta ok, pero la terminal no se registró: ${rt.error}`);
        }
        const ticket: TicketData = { folio: saleId, fecha: new Date().toISOString(), ...ticketBase, qr };
        const usoSaldo = (pagos ?? []).find((p) => p.metodo === "saldo")?.monto_cents ?? 0;
        setRecibo({ ticket, usoSaldo, saldoRestante: Math.max(0, saldo - usoSaldo), conCompra });
        setUltima({ ticket });
        escribir(LS_ULTIMA, { ticket });
        limpiar();
        setQuery("");
        setPaymentOpen(false);
        setCarritoOpen(false);
        router.refresh();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Error al registrar";
        // The credit rule said no: explain it and offer the ways out instead
        // of a toast that vanishes.
        if (esFiado && /^crédito bloqueado:/i.test(msg)) {
          setBloqueo(msg.replace(/^crédito bloqueado:\s*/i, ""));
          // Ruli: the dueños and encargados hear about it right away.
          if (pideAutorizacion && !customer.is_system) pedirAutorizacion(items, manual);
        } else toast.error(msg);
      }
    });
  }

  function liberarYGuardar() {
    startBloqueo(async () => {
      const r = await liberarCreditoHoy(customer.id);
      if (!r.ok) return void toast.error(r.error);
      setBloqueo(null);
      submit();
    });
  }

  function pedirAutorizacion(items: { product_id: string; qty: number; precio_cents?: number }[], manual: number | null) {
    startBloqueo(async () => {
      const r = await solicitarAutorizacion(customer.id, items, manual);
      if (!r.ok) return void toast.error(r.error);
      if (r.data.id) setAut({ id: r.data.id, estado: "pendiente" });
      else {
        // Not blocked anymore (a payment came in meanwhile): just save it.
        setBloqueo(null);
        submit();
      }
    });
  }

  function cerrarBloqueo() {
    if (aut?.estado === "pendiente") void cancelarAutorizacion(aut.id);
    setAut(null);
    setBloqueo(null);
  }

  // Waiting for the answer: poll the request; accepted saves the note at once.
  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  });
  useEffect(() => {
    if (aut?.estado !== "pendiente") return;
    const id = aut.id;
    let vivo = true;
    const t = setInterval(async () => {
      try {
        const r = await fetch(`/api/credito/autorizaciones?id=${id}`, { cache: "no-store" });
        const e = r.ok ? ((await r.json()) as { estado: string; resuelta_por: string | null } | null) : null;
        if (!vivo || !e) return;
        if (e.estado === "aceptada") {
          vivo = false;
          setAut(null);
          setBloqueo(null);
          toast.success(`${e.resuelta_por || "Encargado"} autorizó el crédito`);
          autAceptada.current = id;
          submitRef.current();
        } else if (e.estado === "rechazada") {
          setAut({ id, estado: "rechazada", por: e.resuelta_por });
        } else if (e.estado !== "pendiente") {
          setAut(null);
        }
      } catch {
        // offline: next tick
      }
    }, 2_000);
    return () => {
      vivo = false;
      clearInterval(t);
    };
  }, [aut]);

  function pedirAlAdmin() {
    startBloqueo(async () => {
      const r = await pedirLiberacion(customer.id, `${bloqueo ?? ""} · nota de ${formatMXN(total)}`);
      if (!r.ok) return void toast.error(r.error);
      toast.success("Aviso enviado al admin. Cuando lo libere, toca Reintentar.");
    });
  }

  function onCta() {
    if (!canSubmit) return;
    // A price half typed is not on the ticket yet: never charge around it.
    if (editPrecio) return void toast.info("Falta confirmar el precio: toca Usar o cierra el recuadro.");
    if (porComprar.length) setCompraOpen(true);
    else cobrar();
  }
  function cobrar() {
    if (mode === "prestamo") submit();
    else setPaymentOpen(true);
  }

  function cotizar() {
    if (!lines.length) return;
    startCotizar(async () => {
      const r = await crearCotizacion(
        lines.map((l) => ({ product_id: l.product.id, qty: l.qty })),
        customer.is_system ? null : customer.id,
        null,
        "",
        "mostrador",
        "borrador",
      );
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      toast.success(`Cotización ${r.data.folio} creada`, haySubidos || descManual ? { description: "Sale con los precios normales: el descuento y el precio subido son solo de la venta." } : undefined);
      limpiar();
      router.push(`/cotizaciones/${r.data.id}`);
    });
  }

  // ---- Keyboard: F2 charges, F4 switches to credit, Esc clears. Any other
  // key typed with focus nowhere lands in the search (a USB scanner too).
  const hayOverlay = paymentOpen || compraOpen || apartarOpen || !!pedido || carritoOpen || escaneando || !!detalle || !!recibo || catsAbiertas;
  const teclado = useRef({ onCta, pedirLimpiar, hayOverlay, query });
  teclado.current = { onCta, pedirLimpiar, hayOverlay, query };
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      const k = teclado.current;
      if (k.hayOverlay) return;
      if (e.key === "F2") {
        e.preventDefault();
        k.onCta();
      } else if (e.key === "F4") {
        e.preventDefault();
        setMode((m) => (m === "venta" ? "prestamo" : "venta"));
      } else if (e.key === "Escape") {
        if (k.query) setQuery("");
        else k.pedirLimpiar();
      } else {
        const t = e.target as HTMLElement | null;
        const enCampo = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
        if (!enCampo && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) buscador.current?.focus();
      }
    };
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, [setQuery]);

  const hora = (iso: string) => new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" });
  const resumenCobro = `${count} ${count === 1 ? "pieza" : "piezas"}${customer.is_system ? "" : ` · ${customer.nombre}`}`;

  // ---- The order panel: the right column on a counter, a sheet on a phone.
  const orden = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="text-[15px] font-semibold">Venta en curso</h2>
        {count > 0 && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
            {count} {count === 1 ? "pieza" : "piezas"}
          </span>
        )}
        <div className="ml-auto inline-flex rounded-lg bg-muted p-0.5 text-sm">
          {(["venta", "prestamo"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={cn(
                "h-8 cursor-pointer rounded-md px-3 font-medium",
                mode === m ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {m === "venta" ? "Venta" : "Crédito"}
            </button>
          ))}
        </div>
      </div>

      <div data-base-ui-swipe-ignore className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {lines.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-sm text-muted-foreground">
            <ShoppingCart className="h-8 w-8 text-muted-foreground/40" />
            Toca un producto, escanea su etiqueta o escribe y presiona Enter.
          </div>
        ) : (
          <ul className="divide-y divide-border px-4">
            {lines.map((l) => {
              const u = unit(l.product.id, l.product.price_cents);
              return (
                <li key={l.product.id} className="py-2.5">
                  <div className="flex items-center gap-2.5">
                  <span className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-border">
                    <Thumb src={l.product.image_url} alt={l.product.name} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold">{l.product.name}</p>
                    {l.product.sku && <p className="truncate font-mono text-[11px] font-semibold text-foreground/80">{l.product.sku}</p>}
                    {precioVendedor ? (
                      <button
                        type="button"
                        aria-expanded={editPrecio === l.product.id}
                        aria-label={`Subir el precio de ${l.product.name}`}
                        onClick={() => setEditPrecio((id) => (id === l.product.id ? null : l.product.id))}
                        className="flex min-h-8 max-w-full cursor-pointer flex-wrap items-center gap-x-1.5 text-left text-xs text-muted-foreground hover:text-foreground"
                      >
                        <span className={cn("tabular-nums", esSubido(l.product) && "font-semibold text-foreground")}>{formatMXN(u)} c/u</span>
                        <span className="underline underline-offset-2">{esSubido(l.product) ? "Solo este ticket" : "Subir precio"}</span>
                      </button>
                    ) : (
                      <p className="truncate text-[11px] text-muted-foreground">
                        {formatMXN(l.product.price_cents).replace(".00", "")} c/u
                        {!compraFuera && l.product.inventory_name && ` · ${l.product.inventory_name}`}
                      </p>
                    )}
                    {compraFuera && l.product.inventory_name && (
                      <span
                        className={cn(
                          "mt-0.5 inline-block rounded-lg px-2 py-0.5 text-[11px] font-semibold leading-tight",
                          seCompra(l.product)
                            ? "bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
                            : "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300",
                        )}
                      >
                        {seCompra(l.product) ? `Se compra · ${l.product.inventory_name}` : "En mostrador"}
                      </span>
                    )}
                  </div>
                  <div className="flex h-9 items-center overflow-hidden rounded-lg border border-border">
                    <button
                      type="button"
                      aria-label="Una menos"
                      onClick={() => setQty(l.product.id, l.qty - 1)}
                      className="flex h-full w-8 cursor-pointer items-center justify-center text-muted-foreground hover:bg-muted"
                    >
                      {l.qty === 1 ? <Trash2 className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                    </button>
                    <span className="w-7 text-center text-sm font-semibold tabular-nums">{l.qty}</span>
                    <button
                      type="button"
                      aria-label="Una más"
                      disabled={l.qty >= l.product.quantity}
                      onClick={() => setQty(l.product.id, l.qty + 1)}
                      className="flex h-full w-8 cursor-pointer items-center justify-center text-muted-foreground hover:bg-muted disabled:cursor-default disabled:opacity-30"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <span className="w-20 text-right text-sm font-semibold tabular-nums">{formatMXN(u * l.qty)}</span>
                  </div>
                  {editPrecio === l.product.id && (
                    <PrecioTicket
                      nombre={l.product.name}
                      minimo={Math.max(l.product.price_cents, normal(l.product.id, l.product.price_cents))}
                      actual={u}
                      subido={esSubido(l.product)}
                      onUsar={(c) => ponerSubido(l.product.id, c)}
                      onCerrar={() => setEditPrecio(null)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="space-y-2.5 px-4 pt-1 pb-3">
          <CustomerPicker
            customers={customers}
            value={customer}
            persona={persona}
            onChange={(c, p) => {
              setCustomer(c as PosCustomer);
              setPersona(p ?? null);
              setEntrega({ entrega: "presencial" });
            }}
          />
          {faltaPersona && <p className="text-xs text-amber-800 dark:text-amber-300">Este cliente tiene varios números. Toca el cliente y elige quién pide.</p>}
          {!customer.is_system && <ResumenClienteChip customerId={customer.id} puedeLiberar={puedeLiberar} />}
          {pideEntrega && (
            <EntregaPicker
              value={entrega}
              onChange={setEntrega}
              cobrable={mode === "prestamo"}
              direccionFicha={customer.is_system ? null : (customer.direccion ?? null)}
              recibeSugerido={
                customer.is_system
                  ? null
                  : [persona?.nombre ?? customer.nombre, persona?.telefono ?? customer.telefono].filter(Boolean).join(" · ")
              }
            />
          )}
          {mode === "prestamo" && (
            <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                {pideEntrega && entrega.entrega === "domicilio" && entrega.cobra
                  ? "Nota pendiente · la cobra el repartidor al entregar"
                  : "Se registra como nota de crédito"}
              </p>
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={aMostrador ? "¿Quién debe? Nombre, teléfono o seña" : "¿Qué se acordó? Plazo, referencia…"}
                className="h-10 bg-background text-base sm:text-sm"
              />
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-xs font-medium text-amber-900 dark:text-amber-200">Importe</span>
                <div className={cn("flex h-10 flex-1 items-center gap-1 rounded-lg border bg-background px-3", importeCorto || importeInvalido ? "border-red-400" : "border-border")}>
                  <span className="text-muted-foreground">$</span>
                  <input
                    inputMode="decimal"
                    value={importe}
                    onChange={(e) => setImporte(e.target.value.replace(/[^\d.,]/g, ""))}
                    placeholder="Garantía en efectivo (opcional)"
                    className="w-full min-w-0 bg-transparent text-base tabular-nums outline-hidden sm:text-sm"
                  />
                </div>
              </div>
              {importeCorto ? (
                <p className="text-xs text-red-700 dark:text-red-400">El importe debe cubrir la nota: mínimo {formatMXN(total)}.</p>
              ) : importeCents > 0 ? (
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  Entra {formatMXN(importeCents)} al cajón como garantía. Al cobrar se le regresan {formatMXN(importeCents - total)}; si devuelve la pieza, todo.
                </p>
              ) : null}
              {faltaCliente && <p className="text-xs text-amber-800 dark:text-amber-300">Un crédito necesita cliente registrado. Elige o crea uno arriba.</p>}
              {aMostrador && !fiadoExigeCliente && (
                <p className="text-xs text-amber-800 dark:text-amber-300">Sin cliente registrado, la nota es lo único que dirá quién debe.</p>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-1.5 border-t border-border bg-muted/30 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:pb-3">
        {(origen || puedeDescuento) && lines.length > 0 && (
          <>
            <div className="flex justify-between text-[13px]">
              <span className="text-muted-foreground">Piezas</span>
              <span className="tabular-nums">{formatMXN(subtotal)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[13px]">
              {puedeDescuento ? (
                <button
                  type="button"
                  aria-expanded={editDesc}
                  onClick={() => setEditDesc((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  <Tag className="h-3.5 w-3.5" />
                  {origen ? etiquetaDesc : "Agregar descuento"}
                </button>
              ) : (
                <span className="text-muted-foreground">{etiquetaDesc}</span>
              )}
              {origen && <span className="text-red-700 tabular-nums dark:text-red-400">−{formatMXN(subtotal - total)}</span>}
            </div>
            {puedeDescuento && editDesc && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {!esAdmin && (
                  <p className="w-full text-xs text-muted-foreground">
                    {topeDesc > 0 ? `Hasta ${topeDesc}%, el de Taller` : "Taller está en 0%. El dueño lo cambia en Configuración."}
                  </p>
                )}
                {autoBaja && (
                  <Chip active={descManual == null} onClick={() => ponerDesc(null)}>
                    {tipo ? NOMBRE_TIPO[tipo] : `Cliente ${pctCliente}%`}
                  </Chip>
                )}
                <Chip active={descManual === 0 || (descManual == null && !autoBaja)} onClick={() => ponerDesc(autoBaja ? 0 : null)}>
                  Sin
                </Chip>
                {[...new Set([...DESCUENTOS.filter((d) => d < topeDesc), ...(esAdmin ? [] : topeDesc > 0 ? [topeDesc] : [])])].map((d) => (
                  <Chip key={d} active={descManual === d} onClick={() => ponerDesc(d)}>
                    {d}%
                  </Chip>
                ))}
                {topeDesc > 0 && (
                  <input
                    inputMode="decimal"
                    aria-label="Otro porcentaje"
                    aria-invalid={descPasado}
                    placeholder="Otro %"
                    className={cn("h-9 w-20 rounded-full border bg-background px-3 text-sm outline-hidden", descPasado ? "border-red-500" : "border-border")}
                    onChange={(e) => {
                      const v = Number(e.target.value.replace(",", "."));
                      setDescPasado(v > topeDesc);
                      if (v > 0 && v <= topeDesc) setDescManual(Math.round(v * 100) / 100);
                    }}
                  />
                )}
                {descPasado && (
                  <p role="alert" className="w-full text-xs text-red-700 dark:text-red-400">
                    El máximo es {topeDesc}%.{!esAdmin && " Para más, pídeselo al dueño."}
                  </p>
                )}
                {haySubidos && pct > 0 && <p className="w-full text-xs text-muted-foreground">No aplica a las piezas con precio subido.</p>}
              </div>
            )}
          </>
        )}
        {piezasPorComprar > 0 && (
          <p className="mb-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
            <b>{piezasPorComprar === 1 ? "1 pieza no está en Mostrador." : `${piezasPorComprar} piezas no están en Mostrador.`}</b> Al cobrar se{" "}
            {piezasPorComprar === 1 ? "le pide" : "le piden"} al proveedor por WhatsApp y la venta sale de Mostrador.
          </p>
        )}
        <div className="flex items-baseline justify-between">
          <span className="text-[15px] font-semibold">Total</span>
          <span className="text-[26px] font-bold tracking-tight tabular-nums">
            <NumberFlow value={total / 100} locales="es-MX" format={{ style: "currency", currency: "MXN" }} />
          </span>
        </div>
        <Button
          variant={mode === "prestamo" ? "brand" : "primary"}
          className="mt-1 h-13 w-full rounded-xl text-base"
          onClick={onCta}
          loading={pending}
          disabled={!canSubmit}
        >
          {porComprar.length > 0 ? (
            mode === "prestamo" ? "Elegir proveedor y registrar" : "Elegir proveedor y cobrar"
          ) : mode === "prestamo" ? (
            "Registrar crédito"
          ) : (
            <>
              <Banknote className="h-5 w-5" /> Cobrar {formatMXN(total)}
            </>
          )}
        </Button>
        <div className="flex gap-2 pt-0.5">
          {puedeCotizar && (
            <Button variant="secondary" className="h-10 min-w-0 flex-1 px-2" onClick={cotizar} loading={cotizando} disabled={!lines.length}>
              <FileText className="h-4 w-4 shrink-0" /> <span className="truncate">Cotizar</span>
            </Button>
          )}
          {apartar && (
            <Button variant="secondary" className="h-10 min-w-0 flex-1 px-2" onClick={() => setApartarOpen(true)} disabled={!lines.length || mode === "prestamo"}>
              <Wallet className="h-4 w-4 shrink-0" /> <span className="truncate">Apartar</span>
            </Button>
          )}
          {piezaFuera && (
            <Button variant="secondary" className="h-10 min-w-0 flex-1 px-2" onClick={() => setPiezaFueraOpen(true)} title="Comprar al vecino con efectivo del cajón">
              <Store className="h-4 w-4 shrink-0" /> <span className="truncate">De fuera</span>
            </Button>
          )}
          <Button variant="secondary" className="h-10 w-11 shrink-0 px-0" aria-label="Vaciar venta" onClick={pedirLimpiar} disabled={!lines.length}>
            <Trash2 className="h-4 w-4 text-red-700 dark:text-red-400" />
          </Button>
        </div>
        <p className="hidden pt-0.5 text-center text-[11px] text-muted-foreground lg:block">F2 cobra · F4 crédito · Esc limpia</p>
      </div>
    </div>
  );

  return (
    <section data-ancho="completo" className="pb-28 lg:pb-0">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Punto de venta</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">Busca, escanea o toca para agregar. El stock se descuenta solo.</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
        {ultima && (
          <div className="hidden items-center gap-2.5 rounded-xl border border-border bg-background px-3 py-1.5 sm:flex">
            <Printer className="h-4 w-4 text-muted-foreground" />
            <div className="leading-tight">
              <p className="text-[10px] text-muted-foreground">Última venta</p>
              <p className="text-[13px] font-semibold tabular-nums">
                {formatMXN(ultima.ticket.total)} · {hora(ultima.ticket.fecha)}
              </p>
            </div>
            <Button variant="secondary" className="h-8 px-2.5 text-xs" onClick={() => imprimirTicketNavegador(ultima.ticket)}>
              Reimprimir
            </Button>
          </div>
        )}
        </div>
      </div>

      <div className="lg:pr-[380px]">
        <div>
          {porVehiculo && (
            <div className="mb-3 flex items-center gap-2.5">
            <ModoBusqueda modo={modo} onModo={setModo} />
            {/* By car there's no text box: the picker asks for the model, and a code is
                looked up in "Por código o nombre". The label scanner stays. */}
            {modo === "vehiculo" && (
              <Button variant="brand" className="ml-auto h-11 w-11 shrink-0 rounded-xl px-0" aria-label="Escanear etiqueta" onClick={() => setEscaneando(true)}>
                <QrCode className="h-5 w-5" />
              </Button>
            )}
            </div>
          )}

          {modo === "texto" && (
          <div className="flex gap-2.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
              <input
                ref={buscador}
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    agregarDeTexto(query);
                  }
                }}
                placeholder="Nombre, SKU o modelo"
                enterKeyHint="go"
                className="h-13 w-full rounded-xl border-2 border-foreground bg-background pr-10 pl-11 sm:pr-28 text-base outline-hidden placeholder:text-muted-foreground"
              />
              <span className="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-2">
                {buscando && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                <span className="hidden rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground sm:inline">Enter agrega</span>
              </span>
            </div>
            <Button variant="brand" className="h-13 w-13 shrink-0 rounded-xl px-0" aria-label="Escanear etiqueta" onClick={() => setEscaneando(true)}>
              <QrCode className="h-6 w-6" />
            </Button>
          </div>
          )}

          {categorias.length > 1 && modo === "texto" && (
            <div className="mt-3 flex items-center gap-2">
              <div className="flex flex-1 gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <Chip active={categoria === null} onClick={() => setCategoria(null)}>
                  Todas
                </Chip>
                {chips.map((c) => (
                  <Chip key={c.categoria} active={categoria === c.categoria} onClick={() => setCategoria(categoria === c.categoria ? null : c.categoria)}>
                    {c.categoria} <span className="tabular-nums opacity-60">{c.productos}</span>
                  </Chip>
                ))}
              </div>
              {categorias.length > CHIPS && (
                <button
                  type="button"
                  onClick={() => setCatsAbiertas(true)}
                  className="h-9 shrink-0 cursor-pointer rounded-full border border-border bg-background px-3 text-sm text-muted-foreground hover:bg-muted"
                >
                  Todas ({categorias.length})
                </button>
              )}
            </div>
          )}

          {modo === "vehiculo" ? (
            <>
              <PanelVehiculo b={veh} />
              {vehiculo && (
              <div className="mt-3">
                {piezasVisibles.length === 0 ? (
                  <div className="rounded-2xl border border-border bg-background p-5 sm:p-6">
                    <div className="flex items-start gap-4">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-foreground">
                        <SearchX className="h-5 w-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-lg font-semibold">
                          {cargandoVeh ? "Buscando…" : `No tenemos ${textoFamilia} para ese ${vehiculo.modelo}`}
                        </p>
                        <p className="mt-0.5 text-sm text-muted-foreground">
                          Anótalo con todo y carro: el resurtido pide la pieza del año correcto, no una pieza suelta.
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="brand"
                      className="mt-4 h-12 rounded-xl px-5 text-base"
                      onClick={() => setAnotar({ texto: `${textoFamilia} · ${nombreVehiculo(vehiculo)}`, productId: null })}
                    >
                      <Plus className="h-5 w-5" />
                      Anotar que la piden
                    </Button>
                  </div>
                ) : (
                  <div className={cn(
                      "grid grid-cols-2 gap-2.5 transition-opacity sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6",
                      cargandoVeh && "opacity-60",
                    )}>
                    {agrupar(piezasVisibles.map(comoProducto)).map((filas) => (
                      <ProductCard
                        key={filas[0].id}
                        p={comoTarjeta(filas)}
                        almacen={almacenesDe(filas)}
                        inCart={piezasEnCarrito(filas)}
                        onAdd={() => add(siguiente(filas))}
                        onVerDetalle={() => setDetalle({ p: filas[0], filas })}
                        clickAbreDetalle={clickAbreDetalle}
                        precioBase={precioBase}
                        compat={piezasVisibles.find((x) => x.id === filas[0].id)?.compat ?? null}
                      />
                    ))}
                  </div>
                )}
              </div>
              )}
            </>
          ) : results.length === 0 ? (
            <div className="mt-3 space-y-4">
              {buscando ? (
                <p className="px-1 py-6 text-center text-sm text-muted-foreground">Buscando…</p>
              ) : query.trim().length >= 2 ? (
                <div className="rounded-2xl border border-border bg-background p-5 sm:p-6">
                  <div className="flex items-start gap-4">
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-foreground">
                      <SearchX className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-lg font-semibold">Nadie tiene «{query.trim()}»</p>
                      <p className="mt-0.5 text-sm text-muted-foreground">
                        No está aquí ni en las otras sucursales. Anótalo: así entra al resurtido en vez de perderse.
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <Button variant="brand" className="h-12 rounded-xl px-5 text-base" onClick={() => setAnotar({ texto: query.trim(), productId: null })}>
                      <Plus className="h-5 w-5" />
                      Anotar que lo piden
                    </Button>
                    {piezaFuera && (
                      <Button variant="secondary" className="h-12 rounded-xl px-5 text-base" onClick={() => setPiezaFueraOpen(true)}>
                        <Store className="h-5 w-5" />
                        Comprarla al vecino
                      </Button>
                    )}
                    <span className="text-xs text-muted-foreground">
                      Se guarda con fecha, hora, sucursal y quién atendió.
                    </span>
                  </div>

                  {pedidosPrevios.length > 0 && (
                    <div className="mt-5 border-t border-dashed border-border pt-4">
                      <p className="flex items-center gap-2 text-sm font-medium">
                        Ya lo habían pedido
                        <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300">
                          {pedidosPrevios.length === 1 ? "1 vez" : `${pedidosPrevios.length} veces`}
                        </span>
                      </p>
                      <ul className="mt-2 space-y-1.5">
                        {pedidosPrevios.map((r) => (
                          <li key={r.id} className="text-xs text-muted-foreground tabular-nums">
                            {new Date(r.created_at).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" })}
                            {r.quien && ` · ${r.quien}`}
                            {r.sucursal && ` · ${r.sucursal}`}
                            {r.cliente && ` · ${r.cliente}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                <p className="px-1 py-6 text-center text-sm text-muted-foreground">Sin resultados.</p>
              )}

              {query.trim() && !buscando && (
                <CompatPanel
                  query={query}
                  buscar={buscarCompat}
                  renderItem={(p) => <ProductRow key={p.id} p={p} inCart={cart[p.id] ?? 0} onAdd={() => add(p)} />}
                />
              )}
            </div>
          ) : (
            <>
            {!buscando && query.trim().length >= 2 && results.every((p) => p.quantity === 0) && (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-3.5 dark:border-amber-900 dark:bg-amber-950/30">
                <SearchX className="h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400" />
                <p className="min-w-48 flex-1 text-sm text-amber-900 dark:text-amber-200">
                  Todo lo que coincide con «{query.trim()}» está agotado. Anótalo: la venta que se pierde también cuenta
                  para el resurtido.
                </p>
                <Button
                  variant="brand"
                  className="h-10"
                  onClick={() =>
                    setAnotar({
                      texto: results.length === 1 ? results[0].name : query.trim(),
                      productId: results.length === 1 ? results[0].id : null,
                    })
                  }
                >
                  <Plus className="h-4 w-4" />
                  Anotar que lo piden
                </Button>
              </div>
            )}
            <div className={cn(
                "mt-3 grid grid-cols-2 gap-2.5 transition-opacity sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6",
                buscando && "opacity-60",
              )}>
              {agrupar(results).map((filas) => (
                <ProductCard
                  key={filas[0].id}
                  p={comoTarjeta(filas)}
                  almacen={almacenesDe(filas)}
                  inCart={piezasEnCarrito(filas)}
                  onAdd={() => add(siguiente(filas))}
                  onVerDetalle={() => setDetalle({ p: filas[0], filas })}
                  clickAbreDetalle={clickAbreDetalle}
                  precioBase={precioBase}
                />
              ))}
            </div>
            </>
          )}
        </div>

        {/* Pinned to the right edge, full height: the order scrolls on its own
            while total and buttons stay at the bottom. Under the top bar below xl. */}
        <aside className="fixed top-14 right-0 bottom-0 z-20 hidden w-[380px] flex-col border-l border-border bg-background lg:flex xl:top-0">
          {orden}
        </aside>
      </div>

      <BarraInferior>
        <div className="flex items-center gap-2.5">
          <button type="button" onClick={() => setCarritoOpen(true)} className="min-w-0 cursor-pointer text-left leading-tight">
            <p className="truncate text-[11px] text-muted-foreground">
              {count} {count === 1 ? "pieza" : "piezas"}
              {origen === "tipo" ? ` · precio de ${NOMBRE_TIPO[tipo!].toLowerCase()}` : origen ? ` · con ${pct}% desc.` : ""}
              {mode === "prestamo" ? " · crédito" : ""}
            </p>
            <p className="text-[22px] font-bold tabular-nums">
              <NumberFlow value={total / 100} locales="es-MX" format={{ style: "currency", currency: "MXN" }} />
            </p>
          </button>
          <div className="flex-1" />
          <Button
            variant="secondary"
            className="relative h-13 w-13 rounded-2xl px-0"
            aria-label="Ver carrito"
            onClick={() => setCarritoOpen(true)}
          >
            <ShoppingCart className="h-5 w-5" />
            {count > 0 && (
              <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-foreground px-1 text-[11px] font-semibold text-background tabular-nums">
                {count}
              </span>
            )}
          </Button>
          <Button
            variant={mode === "prestamo" ? "brand" : "primary"}
            className="h-13 rounded-2xl px-6 text-base"
            onClick={() => (lines.length ? onCta() : setCarritoOpen(true))}
            loading={pending}
            disabled={!lines.length}
          >
            {mode === "prestamo" ? "Crédito" : "Cobrar"}
          </Button>
        </div>
      </BarraInferior>

      <Drawer open={carritoOpen} onOpenChange={setCarritoOpen} showSwipeHandle>
        <DrawerContent className="top-24 max-h-none">
          <DrawerTitle className="sr-only">Venta en curso</DrawerTitle>
          {orden}
        </DrawerContent>
      </Drawer>

      <CompraPanel
        open={compraOpen}
        grupos={porComprar}
        elegidos={proveedorDe}
        onElegir={elegirProveedor}
        total={total}
        credito={mode === "prestamo"}
        onClose={() => setCompraOpen(false)}
        onSeguir={() => {
          setCompraOpen(false);
          cobrar();
        }}
      />

      <PaymentSheet
        open={paymentOpen}
        onClose={() => setPaymentOpen(false)}
        total={total}
        resumen={resumenCobro}
        pending={pending}
        comprobanteObligatorio={comprobanteObligatorio}
        saldoDisponible={saldo}
        verComision={esAdmin}
        onConfirm={(metodo, pagos, comprobante, terminalId) => submit(metodo, pagos, comprobante, terminalId)}
      />

      <ApartarPanel
        open={apartarOpen}
        verComision={esAdmin}
        lineas={lines.map((l) => ({
          productId: l.product.id,
          nombre: l.product.name,
          qty: l.qty,
          unit: unit(l.product.id, l.product.price_cents),
        }))}
        clienteInicial={customer.is_system ? "" : `${customer.nombre}${customer.telefono ? ` · ${customer.telefono}` : ""}`}
        onClose={() => setApartarOpen(false)}
        onListo={() => {
          setApartarOpen(false);
          setCarritoOpen(false);
          limpiar();
        }}
      />

      <ApartarPanel
        open={!!pedido}
        verComision={esAdmin}
        pedido={pedido}
        lineas={pedido ? [{ productId: pedido.productId, nombre: pedido.nombre, qty: 1, unit: unit(pedido.productId, pedido.precio_cents) }] : []}
        clienteInicial={customer.is_system ? "" : `${customer.nombre}${customer.telefono ? ` · ${customer.telefono}` : ""}`}
        onClose={() => setPedido(null)}
        onListo={() => setPedido(null)}
      />

      <PiezaFueraPanel
        open={piezaFuera && piezaFueraOpen}
        customers={customers}
        clienteInicial={customer}
        onClose={() => setPiezaFueraOpen(false)}
        onNota={() => {
          setPiezaFueraOpen(false);
          router.refresh();
        }}
        onPagar={(r: PiezaFueraResult) => {
          // Bought and in stock: it goes to the cart and the usual charge
          // follows. Qty straight in — add() would step it one by one.
          setPiezaFueraOpen(false);
          recordar([r.product]);
          setCart((c) => ({ ...c, [r.product.id]: r.qty }));
          setMode("venta");
          setPaymentOpen(true);
        }}
      />

      {bloqueo && (
        <Modal open onClose={cerrarBloqueo} title={aut?.estado === "pendiente" ? "Esperando autorización" : "No se puede dejar a crédito"} className="max-w-md">
          <div className="space-y-3">
            <p className="text-sm font-medium">{customer.nombre}</p>
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{bloqueo}</p>
            <div className="flex flex-col gap-2">
              <Button
                onClick={() => {
                  cerrarBloqueo();
                  setMode("venta");
                  setPaymentOpen(true);
                }}
                disabled={enBloqueo}
              >
                Cobrar de contado
              </Button>
              {puedeLiberar ? (
                <Button variant="secondary" onClick={liberarYGuardar} loading={enBloqueo}>
                  Liberar por hoy y guardar la nota
                </Button>
              ) : pideAutorizacion ? (
                aut?.estado === "pendiente" ? (
                  <p role="status" className="flex items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
                    <span className="size-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
                    Se avisó a los dueños y encargados. Al autorizar, la nota se guarda sola.
                  </p>
                ) : aut?.estado === "rechazada" ? (
                  <p role="status" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">
                    {aut.por || "El encargado"} rechazó el crédito.
                  </p>
                ) : (
                  <Button
                    variant="secondary"
                    onClick={() => pedirAutorizacion(itemsVenta(), descManual)}
                    loading={enBloqueo}
                  >
                    Pedir autorización
                  </Button>
                )
              ) : (
                <>
                  <Button variant="secondary" onClick={pedirAlAdmin} loading={enBloqueo}>
                    Pedir liberación al admin
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setBloqueo(null);
                      submit();
                    }}
                    disabled={enBloqueo}
                  >
                    Ya lo liberó: reintentar
                  </Button>
                </>
              )}
            </div>
          </div>
        </Modal>
      )}

      {escaneando && (
        <EscanerQR
          key={escKey}
          onClose={cerrarEscaner}
          onCodigo={(texto) => {
            alEscanear(texto);
          }}
        />
      )}

      {recibo && (
        <ReciboImpreso ticket={recibo.ticket} usoSaldo={recibo.usoSaldo} saldoRestante={recibo.saldoRestante} onClose={() => setRecibo(null)}>
          {recibo.conCompra && <PedidosDeVenta saleId={recibo.ticket.folio} />}
        </ReciboImpreso>
      )}

      {catsAbiertas && (
        <CategoriaSheet categorias={categorias} activa={categoria} onPick={setCategoria} onClose={() => setCatsAbiertas(false)} />
      )}

      <ProductoSheet
        p={detalle?.p ?? null}
        filas={detalle?.filas ?? []}
        enCarrito={cart}
        verCostos={verCostos}
        onClose={() => setDetalle(null)}
        onAgregar={(p) => {
          add(p);
        }}
        agrupar={agrupar}
        esPedido={(p) => !!inventariosConsulta[p.inventory_id ?? ""]}
        onAbrir={(p, filas) => setDetalle((d) => ({ p, filas, previo: d }))}
        volverA={detalle?.previo?.p.name ?? null}
        onVolver={() => setDetalle((d) => d?.previo ?? null)}
        onAnotarDemanda={(p) => {
          setDetalle(null);
          setAnotar({ texto: p.name, productId: p.id });
        }}
      />

      <AnotarDemanda
        open={!!anotar}
        texto={anotar?.texto ?? ""}
        productId={anotar?.productId ?? null}
        customers={customers}
        recientes={pedidosPrevios}
        onClose={() => setAnotar(null)}
      />

      {confirmDialog}
    </section>
  );
}
