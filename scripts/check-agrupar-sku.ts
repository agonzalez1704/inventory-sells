import assert from "node:assert/strict";
import { agruparPorSku, almacenesDe, marcasDe, siguienteFila } from "../modules/sales/agrupar.ts";

const orden = (id: string) => ({ mostrador: 0, cedis: 1, gdl: 2 })[id] ?? 999;
const vendible = (p: { inventory_id?: string }) => p.inventory_id !== "ajena";
const rows = [
  { id: "g", sku: "DMNN0900", quantity: 99, inventory_id: "gdl" },
  { id: "x", sku: "OTRA", quantity: 1, inventory_id: "mostrador" },
  { id: "m", sku: "dmnn0900 ", quantity: 17, inventory_id: "mostrador" },
  { id: "c0", sku: "9309004", quantity: 0, inventory_id: "mostrador" },
  { id: "c1", sku: "9309004", quantity: 55, inventory_id: "cedis" },
];
const g = agruparPorSku(rows, vendible, orden);
assert.deepEqual(g.map((f) => f.map((r) => r.id)), [["m", "g"], ["x"], ["c1", "c0"]]);
assert.equal(siguienteFila(g[0], {}, vendible).id, "m");
assert.equal(siguienteFila(g[0], { m: 17 }, vendible).id, "g");
assert.equal(siguienteFila(g[2], {}, vendible).id, "c1");
// The counter's 0 loses to Guadalajara's stock (DMNN0800), never the reverse.
const [f800] = agruparPorSku(
  [
    { id: "m", sku: "DMNN0800", quantity: 0, inventory_id: "mostrador" },
    { id: "g", sku: "DMNN0800", quantity: 100, inventory_id: "gdl" },
  ],
  vendible,
  orden,
);
assert.equal(siguienteFila(f800, {}, vendible).id, "g");
assert.deepEqual(marcasDe([{ brand: "GROB" }, { brand: " grob " }, { brand: null }]), ["GROB"]);
assert.deepEqual(marcasDe([{ brand: "GROB" }, { brand: "BASLO" }]), ["GROB", "BASLO"]);
// Same number, two brands: two cards (1032 GROB $355, EAGLE $532).
assert.deepEqual(
  agruparPorSku(
    [
      { id: "e", sku: "1032", quantity: 14, inventory_id: "cedis", brand: "EAGLE" },
      { id: "g", sku: "1032", quantity: 1, inventory_id: "mostrador", brand: "GROB" },
      { id: "g2", sku: "1032", quantity: 3, inventory_id: "cedis", brand: "grob" },
      { id: "n1", sku: "7", quantity: 1, inventory_id: "mostrador", brand: null },
      { id: "n2", sku: "7", quantity: 1, inventory_id: "cedis", brand: "GROB" },
    ],
    vendible,
    orden,
  ).map((f) => f.map((r) => r.id)),
  [["e"], ["g", "g2"], ["n1", "n2"]],
);
// The card's chips: each almacén with stock, or the only one by name.
const f = (inventory_name: string | null, quantity: number) => ({ inventory_name, quantity });
assert.deepEqual(almacenesDe([f("Mostrador", 5), f("CEDIS LEON", 28)]), ["Mostrador 5", "Cedis Leon 28"]);
assert.deepEqual(almacenesDe([f("CEDIS LEON", 2), f("Mostrador", 0)]), ["Cedis Leon"]);
assert.deepEqual(almacenesDe([f("Mostrador", 0), f("CEDIS LEON", 0)]), ["Mostrador"]);
assert.deepEqual(almacenesDe([f(null, 3)]), []);
console.log("ok agrupar-sku");
