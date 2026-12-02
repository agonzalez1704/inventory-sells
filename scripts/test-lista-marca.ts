// A supplier's price list with conversions (ACP).
// node --experimental-strip-types scripts/test-lista-marca.ts [lista.xlsx]
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({
  resolve(s, c, next) {
    try {
      return next(s, c);
    } catch {
      return next(`${s}.ts`, c);
    }
  },
});
const { centavosDe, clasificar, heredar, leerFilas, leerHojas, rolDeEncabezado, sugerirPrefijo } = await import(
  "../modules/catalogo/lista-marca.ts"
);
const { compactar, armarTabla } = await import("../modules/catalogo/equivalencias-excel.ts");

assert.equal(rolDeEncabezado("CONVERSION\nGROB"), "conv:GROB");
assert.equal(rolDeEncabezado("CONVERSION Grob"), "conv:GROB");
assert.equal(rolDeEncabezado("Conversiones"), "conv:?");
assert.equal(rolDeEncabezado("VAZLO"), "conv:BASLO");
assert.equal(rolDeEncabezado("Código SYD"), "conv:SYD");
assert.equal(rolDeEncabezado("COSTO"), "costo");
assert.equal(rolDeEncabezado("SKU"), "sku");
assert.equal(rolDeEncabezado("Observaciones"), "no");
assert.equal(centavosDe(625.494736), 62549);
assert.equal(centavosDe("$ 1,326.61"), 132661);
assert.equal(centavosDe("N/A"), 0);

const hojas = leerHojas([
  { nombre: "Portada", grid: [["Lista de precios 2026"]] },
  {
    nombre: "AMORTIGUADOR",
    grid: [["SKU", "CONVERSION Grob", "COSTO"], ["ACPAML73267", 2709004, 453.02], ["ACPAML8326", null, 754.34]],
  },
  {
    nombre: "SUSPENSION",
    grid: [
      ["SKU", "CONVERSION GROB", "COSTO"],
      ["ACP1016003", "40110-VJ200", 102.11],
      ["ACP40160-50A00", "40160-50A00", 88.77],
      ["ACP1516049", null, 336.04],
      ["acp1603001", null, 457.19],
      ["ACP1503009", "22730776", 1326.61], // left by SYD, right by Grob
      ["ACP1016003", null, 999],
      ["ACP77", null, null],
    ],
  },
]);
assert.deepEqual(hojas.map((h: { nombre: string }) => h.nombre), ["AMORTIGUADOR", "SUSPENSION"]);
assert.equal(sugerirPrefijo(hojas), "ACP");
hojas[1].prefijoDe = "SYD";
const c = { prefijo: "ACP", utilidad: 25, costoConIva: true };
const { filas, repetidas, sinCosto } = leerFilas(hojas, c);
assert.deepEqual(repetidas, ["ACP1016003"]);
assert.deepEqual(sinCosto, ["ACP77"]);
const f = (sku: string) => filas.find((x: { sku: string }) => x.sku === sku)!;
assert.equal(f("ACP1016003").precio, 12764);
assert.deepEqual(f("ACP1016003").pistas, [{ marca: "SYD", clave: "1016003" }, { marca: "GROB", clave: "40110-VJ200" }]);
assert.deepEqual(f("ACPAML8326").pistas, [], "the prefix rule is per sheet");
assert.equal(f("ACP1603001").costo, 45719, "SKU upper-cased");
assert.equal(leerFilas(hojas, { ...c, costoConIva: false }).filas[0].costo, Math.round(45302 * 1.16));

const tabla = [
  ["SYD", "1016003", "g1"], ["GROB", "40110-VJ200", "g1"],
  ["GROB", "40160-50A00", "g2"],
  ["SYD", "1516049", "g3"],
  ["GROB", "2709004", "g4"],
  ["GROB", "22730776", "der"], ["SYD", "1503009", "izq"],
  ["SYD", "1025001", "rotula"], ["GROB", "1025001", "buje"],
  ["EAGLE", "8326", "soporte"],
].map(([marca, clave, grupo]) => ({ marca, clave, grupo }));
const buscar = (k: string) => tabla.filter((n) => compactar(n.clave) === k);
const est = (sku: string) => clasificar(f(sku), "ACP", buscar);
assert.equal(est("ACP1016003").estado, "ligada");
assert.deepEqual(est("ACP1016003").opciones[0].pistas, ["SYD 1016003", "GROB 40110-VJ200"]);
assert.equal(est("ACP40160-50A00").opciones[0].grupo, "g2", "Grob alone is enough");
assert.equal(est("ACP1516049").opciones[0].grupo, "g3", "SYD alone is enough");
assert.equal(est("ACPAML73267").opciones[0].grupo, "g4");
assert.equal(est("ACP1603001").estado, "sin");
assert.equal(est("ACPAML8326").estado, "sin");
assert.equal(est("ACP1503009").estado, "duda", "clues that disagree never link");
const suelta = (clave: string) => clasificar({ sku: "X1", pistas: [{ marca: null, clave }] }, "ACP", buscar);
assert.equal(suelta("1025001").estado, "duda");
assert.equal(suelta("1025001").opciones.length, 2);
assert.equal(suelta("40110VJ200").estado, "ligada", "unknown brand, one part");
assert.equal(suelta("8326").estado, "duda", "short and of no brand");
tabla.push({ marca: "ACP", clave: "ACP1603001", grupo: "a-mano" });
assert.ok(est("ACP1603001").yaLigada, "a link made by hand stands");

const t = (tag_id: string) => ({ tag_id, condicion: null, cilindrada: null });
const p = (sku: string, name: string, tags: string[], sistema: string | null = null) =>
  ({ sku, name, brand: null, familia: null, sistema, descripcion: null, tags: tags.map(t) });
const h = heredar(
  [p("20-1", "HORQUILLA BASLO", ["a", "b", "c"]), p("674", "674", []), p("674", "Horquilla Izq", ["a"], "suspension")],
  (s: string) => s === "674",
)!;
assert.equal(h.nombre, "Horquilla Izq", "Grob's name, from whichever inventory has it");
assert.equal(h.tags.length, 1);
const h2 = heredar([p("K-6540", "K-6540", []), p("SUNN", "ROTULA SUP", ["a"])], (s: string) => s === "K-6540")!;
assert.equal(h2.nombre, "ROTULA SUP", "Grob's own code is not a name");
assert.equal(heredar([p("K-6540", "K-6540", [])], () => true)!.nombre, "");
assert.equal(heredar([], () => true), null);

// A reload of the equivalencias Excel keeps the link: the anchor is 'manual' too.
const re = armarTabla(
  [[{ marca: "GROB", clave: "674" }, { marca: "SYD", clave: "151" }]],
  [
    { marca: "GROB", clave: "674", grupo: "g", origen: "excel" },
    { marca: "SYD", clave: "151", grupo: "g", origen: "manual" },
    { marca: "ACP", clave: "ACP151", grupo: "g", origen: "manual" },
  ],
  () => "nuevo",
);
assert.equal(new Set(re.filas.map((x: { grupo: string }) => x.grupo)).size, 1);

if (process.argv[2]) {
  const XLSX = (await import("xlsx")).default ?? (await import("xlsx"));
  const wb = XLSX.read((await import("node:fs")).readFileSync(process.argv[2]), { type: "buffer" });
  const hs = leerHojas(wb.SheetNames.map((nombre: string) => ({ nombre, grid: XLSX.utils.sheet_to_json(wb.Sheets[nombre], { header: 1, defval: null, raw: true }) })));
  for (const x of hs) console.log(x.nombre, x.filas.length, x.encabezados, x.roles);
  console.log("prefijo", sugerirPrefijo(hs));
}
console.log("ok");
