export type NotaCreditoRow = {
  id: string;
  status: string;
  total_cents: number;
  customer_name: string | null;
  created_at: string;
  sold_by: string | null;
  cobro_al_entregar?: boolean | null;
  sale_items: { qty: number; products: { name: string } | null }[] | null;
  sale_pagos: { monto_cents: number }[] | null;
};

export type NotaCredito = {
  id: string;
  cliente: string;
  piezas: string;
  fecha: string;
  total: number;
  /** What is still owed today, not at the end of the range. */
  resta: number;
  alEntregar: boolean;
};

export type CreditoCorte = { notas: NotaCredito[]; total: number; resta: number };

/** Credit sales of the range. A note without items is a saldo inicial: old debt, not a sale. */
export function resumenCredito(rows: NotaCreditoRow[]): CreditoCorte {
  const notas = rows
    .filter((v) => v.sale_items?.length)
    .map((v) => {
      const pagado = (v.sale_pagos ?? []).reduce((s, p) => s + p.monto_cents, 0);
      return {
        id: v.id,
        cliente: v.customer_name?.trim() || "Sin cliente",
        piezas: v.sale_items!.map((it) => `${it.qty > 1 ? `${it.qty}× ` : ""}${it.products?.name ?? "—"}`).join(" · "),
        fecha: v.created_at,
        total: v.total_cents,
        resta: v.status === "pending" ? Math.max(0, v.total_cents - pagado) : 0,
        alEntregar: v.status === "pending" && !!v.cobro_al_entregar,
      };
    });
  return {
    notas,
    total: notas.reduce((s, n) => s + n.total, 0),
    resta: notas.reduce((s, n) => s + n.resta, 0),
  };
}
