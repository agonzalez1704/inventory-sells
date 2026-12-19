// node scripts/check-precio-ticket.ts
import assert from "node:assert/strict";
import { leerPesos } from "../lib/money.ts";
import { precioEnTicket } from "../modules/precios/reglas.ts";

assert.equal(leerPesos("1,500.50"), 150050);
assert.equal(leerPesos("$80"), 8000);
assert.equal(leerPesos(""), null);
assert.equal(leerPesos("0"), null);
assert.equal(leerPesos("1.2.3"), null);

assert.equal(precioEnTicket(9000, 10000), 9000); // discounted, nothing typed
assert.equal(precioEnTicket(9000, 10000, 12000), 12000); // typed wins, no discount on it
assert.equal(precioEnTicket(9000, 10000, 9500), 9000); // below the list: ignored
assert.equal(precioEnTicket(11000, 10000, 10500), 11000); // pinned above the list
console.log("ok");
