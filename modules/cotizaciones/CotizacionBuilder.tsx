"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Search, Plus, Minus, MapPin, Package, Trash2, FileText } from "lucide-react";
import { formatMXN } from "@/lib/money";
import { buscarProductos, productosPorId } from "@/modules/inventory/buscar";
import { idDeCodigo } from "@/modules/inventory/qr";
import { cn } from "@/lib/utils";
import { foto } from "@/lib/foto";
import { Card } from "@/components/ui/card";
import { BarraInferior } from "@/components/ui/barra-inferior";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { CustomerPicker, type PickerCustomer } from "@/modules/customers/CustomerPicker";
import type { SalesProduct } from "@/modules/sales/SalesScreen";
import { AnimatePresence, m } from "framer-motion";
import NumberFlow from "@number-flow/react";
import { Motion } from "@/components/ui/motion";
import { ProductoSheet } from "@/modules/sales/ProductoSheet";
import { useLongPress } from "@/modules/sales/useLongPress";
import { agruparPorSku, almacenesDe, siguienteFila } from "@/modules/sales/agrupar";
import { piezaDeTexto } from "@/modules/sales/enter";
import type { AlmacenesVenta } from "@/modules/inventory/almacenes-venta";
import { crearCotizacion, editarCotizacion } from "./actions";
import { ModoBusqueda, PanelVehiculo, useBusquedaVehiculo } from "@/modules/vehiculos/BusquedaVehiculo";
import type { PiezaVehiculo } from "@/modules/vehiculos/actions";

const GRID_LIMIT = 24;

export type CotizacionInicial = {
  id: string;
  items: { product_id: string; qty: number }[];
  customerId: string | null;
  notas: string;
};

// The card, wrapped so a long press opens the detail sheet instead of adding a
// line — the same gesture the register has. Its own component because the hook
// cannot be called inside the .map() that renders the grid.
function TarjetaProducto({
  onAdd,
  onVerDetalle,
  children,
}: {
  onAdd: () => void;
  onVerDetalle: () => void;
  children: React.ReactNode;
}) {
  const { handlers, consumioElTap } = useLongPress(onVerDetalle);
  return (
    <m.button
      // Same motion as the register: results arrive rather than appear, and the
      // 2px lift moves from CSS to framer because framer owns `transform` once
      // it animates y.
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      whileHover={{ y: -2 }}
      onClick={() => {
        if (consumioElTap()) return;
        onAdd();
      }}
      {...handlers}
      style={{ WebkitTouchCallout: "none", WebkitUserSelect: "none", userSelect: "none" }}
      className="group relative flex flex-col rounded-2xl border border-border bg-background p-2.5 text-left transition-all hover:border-ring/40 hover:shadow-md hover:shadow-black/5"
    >
      {children}
    </m.button>
  );
}

// A car's part as the card and the cart read it.
function comoProducto(p: PiezaVehiculo): SalesProduct {
  return {
    id: p.id,
    inventory_id: p.inventory_id,
    sku: p.sku,
    name: p.name,
    brand: p.brand,
    size: null,
    category: p.familia_nombre,
    price_cents: p.price_cents,
    cost_cents: p.cost_cents,
    quantity: p.quantity,
    image_url: p.image_url,
  } as SalesProduct;
}

function Thumb({ src, alt }: { src?: string | null; alt: string }) {
  if (src)
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={foto(src, 256)} alt={alt} loading="lazy" className="h-full w-full object-contain" />;
  return (
    <span className="flex h-full w-full items-center justify-center bg-muted text-muted-foreground">
      <Package className="h-5 w-5" />
    </span>
  );
}

export function CotizacionBuilder({
  products,
  productosDeLaCotizacion = [],
  customers,
  verCostos = false,
  initial,
  vendedores = [],
  puedeAsignar = false,
  porVehiculo = false,
  almacenes = {},
}: {
  /** First page of the catalog, shown before any search. */
  products: SalesProduct[];
  /**
   * The products this quote already contains, when editing.
   *
   * The catalog is no longer shipped whole, so a line whose product happens to
   * fall outside the first page would have no entry to resolve against and the
   * item would vanish from the editor — silently, and saving would then drop it
   * from the quote.
   */
  productosDeLaCotizacion?: SalesProduct[];
  customers: PickerCustomer[];
  /** Gates cost and margin in the detail sheet, like everywhere else. */
  verCostos?: boolean;
  initial?: CotizacionInicial;
  vendedores?: { id: string; nombre: string }[];
  puedeAsignar?: boolean;
  /** Offer "Por vehículo" next to the text search, as the POS does. */
  porVehiculo?: boolean;
  /** Which almacén goes first (the counter) and which can sell. */
  almacenes?: AlmacenesVenta;
}) {
  const router = useRouter();
  const mostrador = useMemo(() => customers.find((c) => c.is_system) ?? customers[0], [customers]);

  // Every product this builder has seen: the first page, whatever the quote
  // already had, and anything a later search brings back.
  const [conocidos, setConocidos] = useState<Record<string, SalesProduct>>(() =>
    Object.fromEntries([...products, ...productosDeLaCotizacion].map((p) => [p.id, p])),
  );
  const recordar = useCallback((ps: SalesProduct[]) => {
    setConocidos((prev) => {
      const next = { ...prev };
      for (const p of ps) next[p.id] = p;
      return next;
    });
  }, []);
  const byId = conocidos;

  // Search by car, same as the POS: the customer asking for a quote names
  // their car before they name a part.
  const [modo, setModo] = useState<"texto" | "vehiculo">("texto");
  const alCargarVeh = useCallback(
    (rows: PiezaVehiculo[]) => recordar(rows.map(comoProducto)),
    [recordar],
  );
  const veh = useBusquedaVehiculo({ alCargar: alCargarVeh });
  // The first page and the car's parts come without the almacén's name.
  const almacenDe = useCallback(
    (p: SalesProduct) => p.inventory_name ?? almacenes[p.inventory_id ?? ""]?.name ?? null,
    [almacenes],
  );
  const vendible = useCallback(
    (p: SalesProduct) => almacenes[p.inventory_id ?? ""]?.vendible ?? true,
    [almacenes],
  );
  const agrupar = useCallback(
    (ps: SalesProduct[]) =>
      agruparPorSku(
        ps.map((p) => ({ ...p, inventory_name: almacenDe(p) })),
        vendible,
        (id) => almacenes[id]?.orden ?? 999,
      ),
    [vendible, almacenes, almacenDe],
  );
  // One part, one card: the same number in two almacenes is one piece. The
  // card adds the counter's row first, and shows the stock of all of them.
  const piezasVeh = useMemo(() => agrupar(veh.visibles.map(comoProducto)), [veh.visibles, agrupar]);

  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<Record<string, number>>(
    () => Object.fromEntries((initial?.items ?? []).map((i) => [i.product_id, i.qty])),
  );
  const [customer, setCustomer] = useState<PickerCustomer>(
    () => (initial?.customerId && customers.find((c) => c.id === initial.customerId)) || mostrador,
  );
  const [notas, setNotas] = useState(initial?.notas ?? "");
  const [vendedorId, setVendedorId] = useState("");
  const [pending, startTransition] = useTransition();

  // Vendedor picker only when creating and the user may assign; editing keeps
  // assignment to the detail's reassign control.
  const mostrarVendedor = !initial && puedeAsignar && vendedores.length > 0;

  // Quote lines are not stock-bound (no reserve until conversion) — allow any qty
  // the seller types, catalog stock is only a hint shown on the card.
  //
  // Searching happens in the database: the catalog is 21k products at the
  // refaccionaria, too big to hand the browser and re-filter per keystroke.
  const [results, setResults] = useState<SalesProduct[]>(products);
  const [detalle, setDetalle] = useState<SalesProduct[] | null>(null);
  const [buscando, setBuscando] = useState(false);
  useEffect(() => {
    let cancelado = false;
    setBuscando(true);
    const t = setTimeout(async () => {
      try {
        const rows = (await buscarProductos({ query, limit: GRID_LIMIT })) as SalesProduct[];
        if (cancelado) return;
        setResults(rows);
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
  }, [query, recordar]);

  const lines = Object.entries(cart)
    .map(([id, qty]) => ({ product: byId[id], qty }))
    .filter((l) => l.product);
  const total = lines.reduce((s, l) => s + l.product.price_cents * l.qty, 0);
  const count = lines.reduce((s, l) => s + l.qty, 0);

  function add(id: string) {
    setCart((c) => ({ ...c, [id]: (c[id] ?? 0) + 1 }));
  }

  // Enter adds, as in the POS: type a part, Enter, type the next. The same text
  // while its lookup runs is an impatient second Enter, not a second piece.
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
        p = siguienteFila(agrupar(r.filas)[0], cart, vendible);
      }
      recordar([p]);
      add(p.id);
      toast.success(`Agregado · ${p.name}${p.inventory_name ? ` · ${p.inventory_name}` : ""}`, { duration: 1500 });
      // Only if nobody has typed the next part meanwhile.
      setQuery((q) => (q.trim() === t ? "" : q));
    } catch {
      toast.error("No se pudo buscar. Intenta de nuevo.");
    } finally {
      agregando.current.delete(t);
    }
  }

  function setQty(id: string, qty: number) {
    setCart((c) => {
      if (qty <= 0) {
        const { [id]: _omit, ...rest } = c;
        return rest;
      }
      return { ...c, [id]: qty };
    });
  }

  function guardar(estado: "borrador" | "pendiente") {
    if (lines.length === 0) return;
    const items = lines.map((l) => ({ product_id: l.product.id, qty: l.qty }));
    const customerId = customer.is_system ? null : customer.id;
    startTransition(async () => {
      if (initial) {
        const res = await editarCotizacion(initial.id, items, notas);
        if (!res.ok) return void toast.error(res.error);
        toast.success("Cotización actualizada");
        router.push(`/cotizaciones/${initial.id}`);
      } else {
        const res = await crearCotizacion(items, customerId, vendedorId || null, notas, "mostrador", estado);
        if (!res.ok) return void toast.error(res.error);
        toast.success(`Cotización ${res.data.folio} creada`);
        router.push("/cotizaciones");
      }
      router.refresh();
    });
  }

  const vacio = lines.length === 0;
  const actionButtons = initial ? (
    <Button
      variant="accent"
      size="lg"
      className="w-full"
      onClick={() => guardar("pendiente")}
      loading={pending}
      disabled={vacio}
    >
      Guardar cambios
    </Button>
  ) : (
    <>
      <Button
        variant="secondary"
        size="lg"
        className="flex-1"
        onClick={() => guardar("borrador")}
        disabled={pending || vacio}
      >
        Borrador
      </Button>
      <Button
        variant="accent"
        size="lg"
        className="flex-2"
        onClick={() => guardar("pendiente")}
        loading={pending}
        disabled={vacio}
      >
        {vacio ? "Crear cotización" : `Crear · ${formatMXN(total)}`}
      </Button>
    </>
  );

  function tarjeta(filas: SalesProduct[]) {
    const p = filas[0];
    const inCart = filas.reduce((n, f) => n + (cart[f.id] ?? 0), 0);
    const disponibles = filas.reduce((n, f) => n + f.quantity, 0);
    const lugares = almacenesDe(filas);
    return (
      <TarjetaProducto
        key={p.id}
        onAdd={() => add(siguienteFila(filas, cart, vendible).id)}
        onVerDetalle={() => setDetalle(filas)}
      >
        {inCart > 0 && (
          <span className="absolute right-4 top-4 z-10 flex h-6 min-w-6 items-center justify-center rounded-full bg-accent px-1.5 text-xs font-semibold text-white shadow-sm">
            {inCart}
          </span>
        )}
        <div className="relative mb-2 aspect-square overflow-hidden rounded-xl bg-background">
          <Thumb src={p.image_url} alt={p.name} />
          <span className="absolute bottom-1.5 right-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md transition-transform group-hover:scale-110">
            <Plus className="h-4 w-4" />
          </span>
        </div>
        {/* The part number, first and unmissable. Searching "SHN07"
            returns the 721 and the 712 of the same family, and the
            code is the only thing that tells them apart — the names
            differ by a word buried mid-string. */}
        <p className="font-mono text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {p.sku}
        </p>
        <p className="line-clamp-2 min-h-9 text-sm font-medium leading-tight">{p.name}</p>
        {lugares.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            <MapPin className="h-3 w-3 shrink-0 text-muted-foreground" />
            {lugares.map((a) => (
              <span key={a} className="rounded-sm bg-muted px-1 py-px text-[10px] leading-tight font-medium">
                {a}
              </span>
            ))}
          </div>
        )}
        <div className="mt-auto flex items-center justify-between gap-1 pt-1.5">
          <span className="font-mono text-sm font-semibold tabular-nums text-accent">
            {formatMXN(p.price_cents)}
          </span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{disponibles} disp.</span>
        </div>
      </TarjetaProducto>
    );
  }

  return (
    <Motion>
    <div className="gap-5 pb-32 lg:grid lg:grid-cols-5 lg:pb-0">
      {/* Product picker */}
      <div className="lg:col-span-3">
        {porVehiculo && (
          <div className="mb-3">
            <ModoBusqueda modo={modo} onModo={setModo} />
          </div>
        )}
        {modo === "vehiculo" ? (
          <>
            <PanelVehiculo b={veh} />
            {veh.vehiculo &&
              (piezasVeh.length === 0 ? (
                <p className="px-1 py-6 text-center text-sm text-muted-foreground">
                  {veh.cargando ? "Buscando…" : `No tenemos ${veh.textoFamilia} para ese ${veh.vehiculo.modelo}.`}
                </p>
              ) : (
                <div className={cn("mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3", veh.cargando && "opacity-60")}>
                  {piezasVeh.map(tarjeta)}
                </div>
              ))}
          </>
        ) : (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void agregarDeTexto(query);
                  }
                }}
                autoFocus
                enterKeyHint="go"
                placeholder="Nombre, SKU o modelo"
                className="h-12 rounded-xl pl-10 pr-10 text-base sm:pr-28"
              />
              <span className="pointer-events-none absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-2">
                {buscando && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                <span className="hidden rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground sm:inline">Enter agrega</span>
              </span>
            </div>

            {results.length === 0 ? (
              <p className="px-1 py-6 text-center text-sm text-muted-foreground">Sin resultados.</p>
            ) : (
              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {agrupar(results).map(tarjeta)}
              </div>
            )}
          </>
        )}
      </div>

      {/* Quote panel */}
      <div className="mt-5 lg:col-span-2 lg:mt-0">
        {/* overflow-visible, not hidden: the customer picker's dropdown opens
              UPWARD with its search box at the top, and the card's clip was
              eating exactly that end of it — a list with no search, which is
              how it got reported. Everything inside that needs clipping
              (images, thumbs) carries its own overflow-hidden. */}
          <Card className="overflow-visible lg:sticky lg:top-20">
          <div className="flex items-center gap-2 border-b border-border px-4 py-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent">
              <FileText className="h-4 w-4" />
            </span>
            <h2 className="text-sm font-semibold">{initial ? "Editar cotización" : "Nueva cotización"}</h2>
          </div>

          {/* Same as the register: only the list is swapped out, so the totals
              stay mounted at zero and the first line added has a number to
              count up from. */}
          {lines.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={FileText}
                title="Cotización vacía"
                description="Toca un producto para agregarlo."
                className="border-0 py-10"
              />
            </div>
          ) : (
            <ul className="max-h-80 divide-y divide-border overflow-auto">
                {/* initial={false}: lines restored when editing an existing
                    quote are not new. popLayout so removing one lets the rest
                    close the gap. */}
                <AnimatePresence initial={false} mode="popLayout">
                {lines.map((l) => (
                  <m.li
                    key={l.product.id}
                    layout
                    initial={{ opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    transition={{ opacity: { duration: 0.2 }, layout: { duration: 0.2 } }}
                    className="flex gap-3 px-4 py-3"
                  >
                    <span className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-border">
                      <Thumb src={l.product.image_url} alt={l.product.name} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{l.product.name}</p>
                          {l.product.sku && <p className="truncate font-mono text-xs font-semibold text-foreground/80">{l.product.sku}</p>}
                          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                            {formatMXN(l.product.price_cents)} c/u
                            {almacenDe(l.product) && ` · ${almacenDe(l.product)}`}
                          </p>
                        </div>
                        <m.button
                          whileTap={{ scale: 0.95 }}
                          onClick={() => setQty(l.product.id, 0)}
                          aria-label={`Quitar ${l.product.name}`}
                          className="-mr-1 -mt-1 shrink-0 cursor-pointer rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-red-50 dark:bg-red-950/40 hover:text-red-600 dark:text-red-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </m.button>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <div className="inline-flex items-center overflow-hidden rounded-lg border border-border">
                          <m.button
                            whileTap={{ scale: 0.95 }}
                            onClick={() => setQty(l.product.id, l.qty - 1)}
                            aria-label="Quitar uno"
                            className="flex h-8 w-9 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:bg-muted"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </m.button>
                          <div className="flex h-8 min-w-9 items-center justify-center border-x border-border px-1 text-sm font-medium tabular-nums">
                            <NumberFlow value={l.qty} />
                          </div>
                          <m.button
                            whileTap={{ scale: 0.95 }}
                            onClick={() => setQty(l.product.id, l.qty + 1)}
                            aria-label="Agregar uno"
                            className="flex h-8 w-9 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:bg-muted"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </m.button>
                        </div>
                        <span className="text-sm font-semibold tabular-nums text-accent">
                          {formatMXN(l.product.price_cents * l.qty)}
                        </span>
                      </div>
                    </div>
                  </m.li>
                ))}
              </AnimatePresence>
            </ul>
          )}

          <div className="space-y-3 border-t border-border p-4">
              <CustomerPicker customers={customers} value={customer} onChange={setCustomer} />
              {mostrarVendedor && (
                <select
                  value={vendedorId}
                  onChange={(e) => setVendedorId(e.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-base sm:text-sm"
                  aria-label="Asignar vendedor"
                >
                  <option value="">Asignar vendedor (opcional)</option>
                  {vendedores.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.nombre}
                    </option>
                  ))}
                </select>
              )}
              <Input value={notas} onChange={(e) => setNotas(e.target.value)} placeholder="Notas (opcional)" />

              <div className="space-y-1.5 border-t border-dashed border-border pt-3">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Artículos</span>
                  <span className="tabular-nums">
                    <NumberFlow value={count} />
                  </span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-sm font-medium">Total</span>
                  <span className="font-mono text-2xl font-semibold tabular-nums tracking-tight">
                    <NumberFlow
                      value={total / 100}
                      locales="es-MX"
                      format={{ style: "currency", currency: "MXN" }}
                    />
                  </span>
                </div>
              </div>
            </div>

          {/* Desktop actions live inside the sticky panel and are ALWAYS shown
              (disabled while empty) — never buried at the end of a long product
              scroll, never invisible. */}
          <div className="hidden gap-2 border-t border-border p-4 lg:flex">{actionButtons}</div>
        </Card>
      </div>

      {/* Fixed bottom bar — mobile/narrow only (desktop actions live in the
          sticky panel). Always shown so the CTA never disappears below the
          single-column product grid; disabled while the cart is empty. */}
      <BarraInferior className="flex gap-2">{actionButtons}</BarraInferior>

      <ProductoSheet
        p={detalle?.[0] ?? null}
        filas={detalle ?? []}
        verCostos={verCostos}
        onClose={() => setDetalle(null)}
        onAgregar={(prod) => add(prod.id)}
      />
    </div>
    </Motion>
  );
}
