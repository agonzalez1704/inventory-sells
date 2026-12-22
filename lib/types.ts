export type Role = "admin" | "seller";
// What a payment can be made with. "mixto" is not a method you pick — it marks
// a sale settled with several methods, whose amounts live in sale_pagos.
export type PaymentMethod = "efectivo" | "tarjeta" | "transferencia" | "otro";
export type PaymentMethodStored = PaymentMethod | "mixto" | "saldo";
/**
 * What a SALE can be paid with. Store credit is not a payment method anywhere
 * else — an expense or a supplier advance cannot be paid with it — so it stays
 * out of PaymentMethod, which those screens share.
 */
export type PaymentMethodVenta = PaymentMethod | "saldo";

export interface Profile {
  id: string;
  full_name: string | null;
  role: Role;
}

export interface Inventory {
  id: string;
  name: string;
  /** Where the stock physically sits, when not at the shop. */
  ciudad?: string | null;
  /** Extra business days for delivery from this warehouse. Null = local. */
  entrega_dias_habiles?: number | null;
  /** Hours instead of days, for a warehouse nearby. Never both. */
  entrega_horas?: number | null;
  /** Supplier ships straight to the customer: no own stock, no reserva. */
  es_dropship?: boolean;
  /** Physical branch: only sellers checked in there can sell this stock. */
  sucursal_id?: string | null;
  /** A supplier's stock, loaded only to see it (Grob): never sold from. */
  solo_consulta?: boolean;
  /** Route truck days (ISO 1 = Monday) and each one's order cutoff: free, at this almacén's price. */
  ruta?: { llega: number; corte_dia: number; corte: string }[] | null;
  /** Exprés: arrives expres_dias business days after an order before expres_corte, for a fee per quote. */
  expres_activo?: boolean;
  expres_dias?: number;
  expres_corte?: string;
  expres_costo_cents?: number;
}

export interface Product {
  id: string;
  inventory_id: string;
  sku: string;
  name: string;
  brand: string | null;
  size: string | null;
  color: string | null;
  category: string | null;
  attributes: Record<string, unknown>;
  cost_cents: number;
  price_cents: number;
  quantity: number;
  is_active: boolean;
  etiqueta: string | null;
  image_url: string | null; // public storefront photo
  image_key: string | null; // Storage object key (for replace/delete)
  created_at: string;
  updated_at: string;
}

export type SaleStatus = "pending" | "completed" | "void";

export interface Sale {
  id: string;
  total_cents: number;
  payment_method: PaymentMethodStored | null;
  status: SaleStatus;
  customer_name: string | null;
  note: string | null;
  sold_by: string | null;
  settled_at: string | null;
  created_at: string;
}

// A line in a sale being composed in the UI before commit.
export interface CartLine {
  product_id: string;
  qty: number;
  /** Ruli: not in Mostrador, so the sale buys it from this supplier. */
  proveedor_id?: string;
  /** Ruli: a higher price typed at the till for this ticket only. */
  precio_cents?: number;
}

// One inventory row parsed from an import (Excel/CSV/PDF), pre-commit.
export interface ImportRow {
  sku: string;
  name?: string;
  brand?: string;
  size?: string;
  color?: string;
  cost_cents?: number;
  price_cents?: number;
  quantity?: number;
}
