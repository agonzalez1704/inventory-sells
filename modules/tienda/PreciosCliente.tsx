"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { formatPrecio } from "@/lib/money";
import { MARCA } from "@/lib/marca";
import { NOMBRE_TIPO } from "@/modules/precios/reglas";
import { miCuenta, preciosCliente } from "./cuenta-actions";

// A logged-in customer sees their own price across the store. Prices are
// asked for in one batch per render wave; the checkout and the server price
// the order by the same rule.

type Ctx = { precios: Record<string, number>; pedir: (id: string, lista: number) => void; etiqueta: string };
const PreciosCtx = createContext<Ctx | null>(null);

export function PreciosClienteProvider({ children }: { children: React.ReactNode }) {
  const [cliente, setCliente] = useState<{ id: string; etiqueta: string } | null>(null);
  const [precios, setPrecios] = useState<Record<string, number>>({});
  const cola = useRef(new Map<string, number>());
  const pedidos = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (MARCA.id !== "ruli") return;
    miCuenta()
      .then((c) => {
        const x = c?.clientes[0];
        if (!x) return;
        const etiqueta =
          x.descuento_pct > 0 || !NOMBRE_TIPO[x.tipo] || x.tipo === "publico"
            ? "Tu precio de cliente"
            : `Tu precio de ${NOMBRE_TIPO[x.tipo].toLowerCase()}`;
        setCliente({ id: x.id, etiqueta });
      })
      .catch(() => {});
  }, []);

  const pedir = useCallback(
    (id: string, lista: number) => {
      if (!cliente || pedidos.current.has(id)) return;
      pedidos.current.add(id);
      cola.current.set(id, lista);
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        const lote = [...cola.current].map(([id, precio_cents]) => ({ id, precio_cents }));
        cola.current.clear();
        preciosCliente(cliente.id, lote)
          .then((p) => setPrecios((prev) => ({ ...prev, ...p })))
          .catch(() => {});
      }, 50);
    },
    [cliente],
  );

  return (
    <PreciosCtx.Provider value={cliente ? { precios, pedir, etiqueta: cliente.etiqueta } : null}>
      {children}
    </PreciosCtx.Provider>
  );
}

/** A product's price: the list price, or the customer's when it is lower. */
export function Precio({ id, lista }: { id: string; lista: number }) {
  const ctx = useContext(PreciosCtx);
  useEffect(() => {
    ctx?.pedir(id, lista);
  }, [ctx, id, lista]);
  const suyo = ctx?.precios[id];
  if (suyo == null || suyo >= lista) return <>{formatPrecio(lista)}</>;
  return (
    <span title={ctx!.etiqueta}>
      {formatPrecio(suyo)}{" "}
      <s className="text-[0.75em] font-normal text-muted-foreground">{formatPrecio(lista)}</s>
      <span className="sr-only"> ({ctx!.etiqueta})</span>
    </span>
  );
}
