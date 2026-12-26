// node --no-warnings --experimental-strip-types scripts/check-credito-corte.ts
import assert from "node:assert/strict";
import { resumenCredito, type NotaCreditoRow } from "../modules/caja/credito.ts";

const nota = (x: Partial<NotaCreditoRow>): NotaCreditoRow => ({
  id: "1", status: "pending", total_cents: 1000, customer_name: "Ana", created_at: "2026-12-26T18:00:00Z", sold_by: "u",
  sale_items: [{ qty: 2, products: { name: "BALATA" } }], sale_pagos: [], ...x,
});

const r = resumenCredito([
  nota({}),
  nota({ sale_pagos: [{ monto_cents: 300 }, { monto_cents: 200 }] }),
  nota({ status: "completed", cobro_al_entregar: true }), // paid: owes nothing
  nota({ sale_items: [], total_cents: 99999 }), // saldo inicial: not a sale
]);
assert.equal(r.notas.length, 3);
assert.equal(r.total, 3000);
assert.equal(r.resta, 1500);
assert.equal(r.notas[0].piezas, "2× BALATA");
assert.equal(r.notas[2].alEntregar, false);
assert.deepEqual(resumenCredito([]), { notas: [], total: 0, resta: 0 });
console.log("credito-corte: ok");
