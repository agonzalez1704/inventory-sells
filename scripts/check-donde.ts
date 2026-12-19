// node --experimental-strip-types scripts/check-donde.ts
import assert from "node:assert/strict";
import { A_DOMICILIO, EN_SUCURSAL, comoLlega, entregaDe, hayQueTraer, sinNombreDeAlmacen, unaPorEntrega } from "../modules/tienda/donde.ts";

assert.equal(entregaDe("m", "m"), EN_SUCURSAL);
assert.equal(entregaDe("cedis", "m"), A_DOMICILIO);
assert.equal(entregaDe(null, "m"), null);
assert.equal(entregaDe("cedis", null), null);

const v = (id: string, almacen: string | null, disponible = true) => ({ id, almacen, disponible });
const ids = (xs: { id: string }[]) => xs.map((x) => x.id).join();
assert.equal(ids(unaPorEntrega([v("a", A_DOMICILIO), v("b", EN_SUCURSAL), v("c", A_DOMICILIO)])), "a,b");
// A sold-out cheapest one gives way to the one that can be bought.
assert.equal(ids(unaPorEntrega([v("a", A_DOMICILIO, false), v("c", A_DOMICILIO)])), "c");
assert.equal(ids(unaPorEntrega([v("a", null), v("b", null)])), "a,b");

assert.equal(hayQueTraer([{ almacen: EN_SUCURSAL }]), false);
assert.equal(hayQueTraer([{ almacen: EN_SUCURSAL }, { almacen: A_DOMICILIO }]), true);
assert.equal(hayQueTraer([{ almacen: "CEDIS" }, { almacen: null }]), false); // other shops

assert.equal(comoLlega(EN_SUCURSAL, "envio"), A_DOMICILIO);
assert.equal(comoLlega(EN_SUCURSAL, "recoger"), "Recoger hoy en sucursal");
assert.equal(comoLlega(A_DOMICILIO, "recoger"), "Recoger cuando llegue a sucursal");
assert.equal(comoLlega("Centro", "recoger"), "Centro");

assert.equal(sinNombreDeAlmacen("Mostrador"), EN_SUCURSAL);
assert.equal(sinNombreDeAlmacen("CEDIS LEON"), A_DOMICILIO);
assert.equal(sinNombreDeAlmacen(A_DOMICILIO), A_DOMICILIO);
assert.equal(sinNombreDeAlmacen(null), null);
console.log("donde ok");
