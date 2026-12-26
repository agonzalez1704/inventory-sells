import assert from "node:assert/strict";
import { diezDigitos, parametrosPedido, textoPedido } from "../modules/compras/pedido-texto.ts";
import { juntarLineas } from "../modules/sales/agrupar.ts";

const piezas = [
  { qty: 2, sku: "1209004", nombre: "Amortiguador del.  der.\nTL 09-13", marca: "GROB" },
  { qty: 1, sku: "1032", nombre: "Buje tras. Civic EAGLE", marca: "Eagle" },
];
const t = textoPedido("Jorge", "Refaccionaria Ruli", piezas, "C-0012", null);
assert.match(t, /^Hola Jorge, somos Refaccionaria Ruli\./);
assert.ok(t.includes("• 2 × 1209004 Amortiguador del. der. TL 09-13 (GROB)"));
assert.ok(t.includes("• 1 × 1032 Buje tras. Civic EAGLE\n"), "brand already in the name is not repeated");
assert.ok(t.includes("Referencia: C-0012\n"));
assert.ok(textoPedido("Jorge", "Ruli", piezas, "C-0012", "CEDIS  Hidalgo").includes("Referencia: C-0012 (para recoger en CEDIS Hidalgo)\n"));

const p = parametrosPedido("Jorge", piezas, "C-0012", "Hidalgo")!;
assert.equal(p[2], "C-0012 (para recoger en Hidalgo)");
assert.equal(p.length, 3);
assert.ok(p.every((x) => !/[\n\t]| {4,}/.test(x)), "Meta rejects line breaks in template variables");
assert.equal(parametrosPedido("Jorge", Array(30).fill(piezas[0]), "C-1", null), null, "too long is never cut silently");

assert.equal(diezDigitos("+52 1 477 123 4567"), "4771234567");
assert.equal(diezDigitos("477 123 4567"), "4771234567");
assert.equal(diezDigitos("123 4567"), null);
assert.equal(diezDigitos(null), null);

// 1 at $319.37 and 2 at $321.55: three to return at the average, as the database does.
const j = juntarLineas([
  { product_id: "a", qty: 1, unit_price_cents: 31937 },
  { product_id: "b", qty: 1, unit_price_cents: 100 },
  { product_id: "a", qty: 2, unit_price_cents: 32155 },
]);
assert.deepEqual(j, [
  { product_id: "a", qty: 3, unit_price_cents: 32082 },
  { product_id: "b", qty: 1, unit_price_cents: 100 },
]);
console.log("ok");
