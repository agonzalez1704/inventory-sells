"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { MARCA } from "@/lib/marca";
import { A_DOMICILIO, EN_SUCURSAL, hayQueTraer, sinNombreDeAlmacen } from "./donde";

// Cart lives in localStorage so a reload (or a WhatsApp detour) doesn't lose it.
// Prices/stock here are only for DISPLAY — the order RPC re-reads both from the
// catalog, so a stale cart can never set the price we charge.
const KEY = "ld_cart_v1";

export type CartItem = {
  id: string;
  nombre: string;
  precio_cents: number;
  imagen: string | null;
  qty: number;
  max: number; // stock snapshot, to keep the stepper sane
  /** Warehouse it ships from, when the same part sits in several. */
  almacen?: string | null;
};

/**
 * How the order will be received. Chosen in the cart, finished in checkout —
 * so it lives with the cart and survives a reload the same way.
 */
export type Entrega = {
  tipo: "envio" | "recoger";
  /** Pickup only: "yo" holds without paying; "uber" means someone else
   *  collects with just the folio, so it must be paid online. */
  quien: "yo" | "uber";
  /** Branch name; null = not chosen yet (the first one is assumed). */
  sucursal: string | null;
};

const KEY_ENTREGA = "ld_entrega_v1";

// Most customers are local and come in person: the approved design opens on
// pickup, held without paying.
export const ENTREGA_INICIAL: Entrega = { tipo: "recoger", quien: "yo", sucursal: null };

type CartCtx = {
  entrega: Entrega;
  setEntrega: (e: Entrega) => void;
  items: CartItem[];
  count: number;
  subtotal: number;
  /** `abrir` false: added from a list, where the cart opening on every tap
   *  would bury the next part. */
  add: (item: Omit<CartItem, "qty">, qty?: number, abrir?: boolean) => void;
  setQty: (id: string, qty: number) => void;
  remove: (id: string) => void;
  clear: () => void;
  open: boolean;
  setOpen: (o: boolean) => void;
  ready: boolean;
};

const Ctx = createContext<CartCtx | null>(null);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [open, setOpen] = useState(false);
  const [entrega, setEntrega] = useState<Entrega>(ENTREGA_INICIAL);
  // Avoid rendering a "0" badge during hydration before localStorage is read.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as CartItem[];
        if (Array.isArray(parsed))
          setItems(
            parsed
              .filter((i) => i?.id && i.qty > 0)
              .map((i) => (MARCA.id === "ruli" ? { ...i, almacen: sinNombreDeAlmacen(i.almacen) } : i)),
          );
      }
    } catch {
      // corrupt payload — start clean rather than crash the storefront
    }
    try {
      const e = JSON.parse(localStorage.getItem(KEY_ENTREGA) ?? "null") as Partial<Entrega> | null;
      if (e && (e.tipo === "envio" || e.tipo === "recoger") && (e.quien === "yo" || e.quien === "uber")) {
        setEntrega({ tipo: e.tipo, quien: e.quien, sucursal: typeof e.sucursal === "string" ? e.sucursal : null });
      }
    } catch {
      // same: a bad stored choice just falls back to the default
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
    } catch {
      // quota/private mode — the cart just won't persist
    }
  }, [items, ready]);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(KEY_ENTREGA, JSON.stringify(entrega));
    } catch {
      // quota/private mode — the choice just won't persist
    }
  }, [entrega, ready]);

  // Ruli: the button the customer tapped already says how they want it, so the
  // order opens on that. Only the first part that has to travel moves it: after
  // that, "¿Cómo lo recibes?" is theirs.
  const vacio = items.length === 0;
  const trae = hayQueTraer(items);
  const add = useCallback((item: Omit<CartItem, "qty">, qty = 1, abrir = true) => {
    if (item.almacen === A_DOMICILIO && !trae) setEntrega((e) => ({ ...e, tipo: "envio" }));
    else if (item.almacen === EN_SUCURSAL && vacio) setEntrega((e) => ({ ...e, tipo: "recoger" }));
    setItems((cur) => {
      const found = cur.find((i) => i.id === item.id);
      if (found) {
        const next = Math.min(found.qty + qty, item.max);
        return cur.map((i) => (i.id === item.id ? { ...i, ...item, qty: next } : i));
      }
      return [...cur, { ...item, qty: Math.min(qty, item.max) }];
    });
    if (abrir) setOpen(true);
  }, [trae, vacio]);

  const setQty = useCallback((id: string, qty: number) => {
    setItems((cur) =>
      cur
        .map((i) => (i.id === id ? { ...i, qty: Math.max(0, Math.min(qty, i.max)) } : i))
        .filter((i) => i.qty > 0),
    );
  }, []);

  const remove = useCallback(
    (id: string) => setItems((cur) => cur.filter((i) => i.id !== id)),
    [],
  );
  const clear = useCallback(() => setItems([]), []);

  const value = useMemo<CartCtx>(() => {
    const count = items.reduce((s, i) => s + i.qty, 0);
    const subtotal = items.reduce((s, i) => s + i.precio_cents * i.qty, 0);
    return { entrega, setEntrega, items, count, subtotal, add, setQty, remove, clear, open, setOpen, ready };
  }, [entrega, items, add, setQty, remove, clear, open, ready]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCart(): CartCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useCart fuera de CartProvider");
  return c;
}
