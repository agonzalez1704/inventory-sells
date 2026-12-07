// Run: npx tsx scripts/check-saldo-corrido.ts
import assert from "node:assert/strict";
import { conSaldo } from "../modules/tienda/saldo-corrido";

// Newest first: note 3,120 → abono 5,000 → note 2,150; the customer owes 8,420 today.
const r = conSaldo([{ monto_cents: 312000 }, { monto_cents: -500000 }, { monto_cents: 215000 }], 842000);
assert.deepEqual(r.map((m) => m.saldo_cents), [842000, 530000, 1030000]);
// What was owed before the oldest line shown.
assert.equal(r[2].saldo_cents - r[2].monto_cents, 815000);
assert.deepEqual(conSaldo([], 100), []);
console.log("saldo corrido ok");
