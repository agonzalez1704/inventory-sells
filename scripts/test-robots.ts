// What a crawler may open, judged the way Google does: the longest matching
// rule wins, and allow wins a tie. Pass the site to check.
// node --experimental-strip-types scripts/test-robots.ts https://www.refaccionariaruli.com
import assert from "node:assert/strict";

const txt = await (await fetch(`${process.argv[2] ?? "http://localhost:3000"}/robots.txt`)).text();
const reglas = [...txt.matchAll(/^(Allow|Disallow): (\S+)/gm)].map(([, tipo, ruta]) => ({
  ok: tipo === "Allow",
  largo: ruta.length,
  re: new RegExp("^" + ruta.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")),
}));
const puede = (url: string) =>
  reglas.filter((r) => r.re.test(url)).sort((a, b) => b.largo - a.largo || Number(b.ok) - Number(a.ok))[0]?.ok ?? true;

for (const u of ["/", "/tienda", "/tienda/abc", "/icono-ruli.svg", "/icono-ruli-192.png", "/_next/static/x.css", "/landing/ruli-carro.webp"])
  assert.equal(puede(u), true, `debe abrir ${u}`);
for (const u of ["/inventario", "/cotizacion", "/?x=1", "/tienda?page=2", "/tienda?cat=a&marca=b", "/tienda/abc?x=1", "/api/x"])
  assert.equal(puede(u), false, `debe cerrar ${u}`);
console.log("ok");
