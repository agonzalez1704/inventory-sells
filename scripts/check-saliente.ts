// node --experimental-strip-types scripts/check-saliente.ts
import assert from "node:assert/strict";
import { textoSaliente } from "../lib/wa-saliente.ts";

const id = "wamid.1";
assert.equal(textoSaliente({ id, type: "text", text: { body: " Va en camino " } }), "Va en camino");
assert.equal(textoSaliente({ id, type: "text", kapso: { content: "Hola", origin: "business_app" } }), "Hola");
assert.equal(textoSaliente({ id, type: "image", image: { caption: "Cremallera" } }), "[foto] Cremallera");
assert.equal(textoSaliente({ id, type: "image" }), "[foto] Imagen");
assert.equal(textoSaliente({ id, type: "document", document: { filename: "nota.pdf" } }), "[documento] nota.pdf");
assert.equal(textoSaliente({ id, type: "audio" }), "[nota de voz]");
assert.equal(textoSaliente({ id, type: "template", kapso: { content: "Tu pedido" } }), "Tu pedido");
assert.equal(textoSaliente({ id, type: "reaction", kapso: { content: "👍" } }), null);
assert.equal(textoSaliente({ id, type: "text", text: { body: "viejo" }, kapso: { origin: "history_sync" } }), null);
assert.equal(textoSaliente({ type: "text", text: { body: "sin id" } }), null);
console.log("✓ saliente");
