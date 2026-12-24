// node --experimental-strip-types scripts/check-costo-ticket.ts
import assert from "node:assert/strict";
import { coincide, costoConIva, diferenciaPct, estadoTicket } from "../modules/compras/costo-ticket.ts";

assert.equal(costoConIva(336.96, false), 33696);
assert.equal(costoConIva(290.48, true), 33696, "IVA on top of the lines");

assert.ok(coincide(10000, 10100) && coincide(10000, 9900), "exactly 1% is fine");
assert.ok(!coincide(10000, 10101) && !coincide(10000, 9899), "past 1%, either way");
assert.equal(diferenciaPct(10000, 10800), "+8%");
assert.equal(diferenciaPct(33696, 33278), "-1.2%");

const t = "2026-12-24";
const l = (a: number, b: number | null) => ({ costo_unitario_cents: a, costo_proveedor_cents: b });
assert.equal(estadoTicket(null, [l(100, null)]), null);
assert.equal(estadoTicket(t, [l(10000, 10050)]), "coincide");
assert.equal(estadoTicket(t, [l(10000, 10050), l(10000, 12000)]), "no_coincide");
assert.equal(estadoTicket(t, [l(10000, 10050), l(10000, null)]), "revisar", "a piece the ticket did not show");
assert.equal(estadoTicket(t, [l(0, 12000)]), "revisar", "we have no cost to compare");
console.log("ok");
