"use client";

import { useEffect, useMemo, useState } from "react";
import { Car, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { VehiculoPicker, guardarReciente, nombreVehiculo } from "./VehiculoPicker";
import { piezasDeVehiculo, type PiezaVehiculo, type Vehiculo } from "./actions";

// Search by car, shared by the POS and the quote builder: the counter's first
// question at Ruli is the same whether the customer pays now or later.

export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-sm whitespace-nowrap capitalize",
        active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}

const SIN_SISTEMA = "_sin";

type Cuenta = { id: string; nombre: string; n: number };

/**
 * The car, its parts and the system / family / brand filters over them.
 * `alCargar` hands each fresh load to the caller (the cart keeps a map of every
 * product it has seen); `refrescar` re-reads the parts when it changes, e.g.
 * the page's products after a sale moved stock.
 */
export function useBusquedaVehiculo({
  alCargar,
  refrescar,
}: { alCargar?: (rows: PiezaVehiculo[]) => void; refrescar?: unknown } = {}) {
  const [vehiculo, setVehiculo] = useState<Vehiculo | null>(null);
  const [sistema, setSistema] = useState<string | null>(null);
  // Several at once: the customer asks for shocks and control arms together.
  const [familiasSel, setFamiliasSel] = useState<string[]>([]);
  const [marcaPieza, setMarcaPieza] = useState<string | null>(null);
  const [soloStock, setSoloStock] = useState(false);
  const [piezas, setPiezas] = useState<PiezaVehiculo[]>([]);
  const [cargando, setCargando] = useState(false);

  // The car decides the results while it is set.
  useEffect(() => {
    if (!vehiculo) {
      setPiezas([]);
      return;
    }
    let vivo = true;
    setCargando(true);
    piezasDeVehiculo({
      marca: vehiculo.marca,
      modelo: vehiculo.modelo,
      anio: vehiculo.anio,
      version: vehiculo.version ?? null,
      soloStock,
    })
      .then((rows) => {
        if (!vivo) return;
        setPiezas(rows);
        alCargar?.(rows);
      })
      .catch(() => vivo && setPiezas([]))
      .finally(() => vivo && setCargando(false));
    return () => {
      vivo = false;
    };
  }, [vehiculo, soloStock, alCargar, refrescar]);

  // Filter counts are parts, not stock rows: "Cremallera 2" means two parts.
  const piezasUnicas = useMemo(() => {
    const vistos = new Set<string>();
    return piezas.filter((p) => {
      const k = p.sku.trim().toUpperCase();
      return !vistos.has(k) && (vistos.add(k), true);
    });
  }, [piezas]);

  // Two levels, the way the counter asks: the system first ("dame suspensión"),
  // its families inside it ("horquillas, amortiguadores").
  const sistemas = useMemo(() => {
    const cuenta = new Map<string, Cuenta>();
    for (const p of piezasUnicas) {
      const id = p.sistema ?? SIN_SISTEMA;
      cuenta.set(id, { id, nombre: p.sistema_nombre ?? "Sin sistema", n: (cuenta.get(id)?.n ?? 0) + 1 });
    }
    return [...cuenta.values()].sort((a, b) => b.n - a.n || a.nombre.localeCompare(b.nombre, "es"));
  }, [piezasUnicas]);

  const familias = useMemo(() => {
    const cuenta = new Map<string, Cuenta>();
    for (const p of piezasUnicas) {
      if (!p.familia) continue;
      if (sistema && (p.sistema ?? SIN_SISTEMA) !== sistema) continue;
      cuenta.set(p.familia, {
        id: p.familia,
        nombre: p.familia_nombre ?? p.familia,
        n: (cuenta.get(p.familia)?.n ?? 0) + 1,
      });
    }
    return [...cuenta.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  }, [piezasUnicas, sistema]);

  // The part's brand (GROB, YOKOMITSU), counted inside the system and family
  // already chosen; offered only when there is a choice to make.
  const marcasPieza = useMemo(() => {
    const cuenta = new Map<string, number>();
    for (const p of piezasUnicas) {
      if (!p.brand) continue;
      if (sistema && (p.sistema ?? SIN_SISTEMA) !== sistema) continue;
      if (familiasSel.length && !familiasSel.includes(p.familia ?? "")) continue;
      cuenta.set(p.brand, (cuenta.get(p.brand) ?? 0) + 1);
    }
    return [...cuenta].map(([nombre, n]) => ({ nombre, n })).sort((a, b) => b.n - a.n);
  }, [piezasUnicas, sistema, familiasSel]);

  const visibles = useMemo(
    () =>
      piezas.filter(
        (p) =>
          (!sistema || (p.sistema ?? SIN_SISTEMA) === sistema) &&
          (!familiasSel.length || familiasSel.includes(p.familia ?? "")) &&
          (!marcaPieza || p.brand === marcaPieza),
      ),
    [piezas, sistema, familiasSel, marcaPieza],
  );

  const textoFamilia = familiasSel.length
    ? familias.filter((f) => familiasSel.includes(f.id)).map((f) => f.nombre).join(", ") || "esa pieza"
    : sistema
      ? (sistemas.find((x) => x.id === sistema)?.nombre ?? "esa pieza")
      : "esa pieza";

  function elegir(v: Vehiculo | null) {
    setVehiculo(v);
    setSistema(null);
    setFamiliasSel([]);
    setMarcaPieza(null);
    if (v) guardarReciente(v);
  }

  return {
    vehiculo,
    elegir,
    piezas,
    visibles,
    cargando,
    soloStock,
    setSoloStock,
    sistema,
    setSistema,
    familiasSel,
    setFamiliasSel,
    marcaPieza,
    setMarcaPieza,
    sistemas,
    familias,
    marcasPieza,
    textoFamilia,
  };
}

export type BusquedaVehiculo = ReturnType<typeof useBusquedaVehiculo>;

/** The picker until a car is chosen; then the car, kept in view, and its filters. */
export function PanelVehiculo({ b }: { b: BusquedaVehiculo }) {
  const { vehiculo, piezas, cargando, soloStock, sistema, familiasSel, marcaPieza, sistemas, familias, marcasPieza } = b;
  if (!vehiculo)
    return (
      <div className="mt-4">
        <VehiculoPicker onElegir={b.elegir} />
      </div>
    );
  return (
    <div className="mt-3 space-y-3">
      {/* The car stays in view the whole sale: it's the question the counter
          just asked. */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-brand/40 bg-brand-soft/40 p-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-foreground">
          <Car className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="font-semibold">{nombreVehiculo(vehiculo)}</p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {cargando
              ? "Buscando…"
              : `${piezas.length} ${piezas.length === 1 ? "pieza" : "piezas"} · ${piezas.filter((x) => x.quantity > 0).length} en piso`}
          </p>
        </div>
        <div className="flex-1" />
        <Button variant="secondary" className="h-10" onClick={() => b.elegir(null)}>
          Cambiar carro
        </Button>
        <button
          type="button"
          onClick={() => b.setSoloStock((v) => !v)}
          aria-pressed={soloStock}
          className={cn(
            "inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border px-4 text-sm",
            soloStock
              ? "border-emerald-500 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
              : "border-border bg-background",
          )}
        >
          Solo con existencia
        </button>
      </div>

      {sistemas.length > 0 && (
        <div className="space-y-2">
          <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <Chip active={sistema === null} onClick={() => { b.setSistema(null); b.setFamiliasSel([]); }}>
              Todo el carro <span className="tabular-nums opacity-60">{piezas.length}</span>
            </Chip>
            {sistemas.map((x) => (
              <Chip
                key={x.id}
                active={sistema === x.id}
                onClick={() => {
                  b.setSistema(sistema === x.id ? null : x.id);
                  b.setFamiliasSel([]);
                }}
              >
                {x.nombre} <span className="tabular-nums opacity-60">{x.n}</span>
              </Chip>
            ))}
          </div>
          {familias.length > 1 && (
            // Wraps on a computer: picking several means seeing them all.
            <div className="flex gap-2 overflow-x-auto pb-1 pl-1 [scrollbar-width:none] lg:max-h-44 lg:flex-wrap lg:overflow-y-auto lg:[scrollbar-width:thin]">
              <span className="flex items-center pr-1 text-xs text-muted-foreground">
                {sistema ? sistemas.find((x) => x.id === sistema)?.nombre : "Pieza"}:
              </span>
              <Chip active={familiasSel.length === 0} onClick={() => b.setFamiliasSel([])}>
                Todas
              </Chip>
              {familias.map((f) => (
                <Chip
                  key={f.id}
                  active={familiasSel.includes(f.id)}
                  onClick={() =>
                    b.setFamiliasSel((xs) => (xs.includes(f.id) ? xs.filter((x) => x !== f.id) : [...xs, f.id]))
                  }
                >
                  {f.nombre} <span className="tabular-nums opacity-60">{f.n}</span>
                </Chip>
              ))}
            </div>
          )}
          {(marcasPieza.length > 1 || marcaPieza) && (
            <div className="flex gap-2 overflow-x-auto pb-1 pl-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <span className="flex items-center pr-1 text-xs text-muted-foreground">Marca:</span>
              <Chip active={marcaPieza === null} onClick={() => b.setMarcaPieza(null)}>
                Todas
              </Chip>
              {marcasPieza.map((m) => (
                <Chip key={m.nombre} active={marcaPieza === m.nombre} onClick={() => b.setMarcaPieza(marcaPieza === m.nombre ? null : m.nombre)}>
                  {m.nombre} <span className="tabular-nums opacity-60">{m.n}</span>
                </Chip>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The mode switch both screens put above the search. */
export function ModoBusqueda({
  modo,
  onModo,
}: {
  modo: "texto" | "vehiculo";
  onModo: (m: "texto" | "vehiculo") => void;
}) {
  return (
    <div className="inline-flex rounded-xl bg-muted p-1 text-sm">
      {(
        [
          ["vehiculo", "Por vehículo"],
          ["texto", "Por código o nombre"],
        ] as const
      ).map(([k, label]) => (
        <button
          key={k}
          type="button"
          onClick={() => onModo(k)}
          className={cn(
            "inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg px-4 font-medium",
            modo === k ? "bg-background shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {k === "vehiculo" ? <Car className="h-4 w-4" /> : <Search className="h-4 w-4" />}
          {label}
        </button>
      ))}
    </div>
  );
}

