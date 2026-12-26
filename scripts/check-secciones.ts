import assert from "node:assert/strict";
import { esCobranza, seccionDe } from "../modules/agent/secciones.ts";
import { etiquetaCompra, folioVenta, yaRecogida } from "../modules/compras/estado.ts";

const c = { estado: "bot", proveedor: null, cobranza: false } as const;
assert.equal(seccionDe(c), "ia");
assert.equal(seccionDe({ ...c, estado: "asesor" }), "ventas");
assert.equal(seccionDe({ ...c, cobranza: true }), "cobranza");
assert.equal(seccionDe({ ...c, estado: "asesor", cobranza: true }), "cobranza", "a person driving it is still cobranza");
assert.equal(seccionDe({ estado: "asesor", proveedor: "GROB", cobranza: true }), "compras");
assert.equal(esCobranza("Hola Beto, te recuerdo la nota del 12 dic 26 (Buje). Quedan $100.00 por pagar. ¡Gracias!"), true);
assert.equal(esCobranza("Hola Beto, te comparto tu estado de cuenta:\n\nTotal: $100.00"), true);
assert.equal(esCobranza("¿Me pasas la nota del amortiguador?"), false);

const nada = { surtida_at: null, en_camino_at: null, entregada_at: null };
assert.equal(yaRecogida(null, nada), false);
assert.equal(yaRecogida(null, null), false);
assert.equal(yaRecogida("2026-12-26", nada), true);
assert.equal(yaRecogida(null, { ...nada, surtida_at: "2026-12-26" }), true);
assert.equal(etiquetaCompra({ estado: "recibida" }).texto, "Recibida");
assert.equal(etiquetaCompra({ estado: "recibida", venta: { recogida: false } }).texto, "Por recoger");
assert.equal(etiquetaCompra({ estado: "cancelada", venta: { recogida: true } }).texto, "Cancelada");
assert.equal(folioVenta("7848c438-61b3-4537-a3aa-6c950377f3eb"), "7848C438");
console.log("ok");
