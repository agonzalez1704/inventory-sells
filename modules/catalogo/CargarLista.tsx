"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { toast } from "sonner";
import { AlertTriangle, Check, FileSpreadsheet, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { unwrap } from "@/lib/errors";
import { formatMXN } from "@/lib/money";
import {
  cuentas,
  leerFilas,
  leerHojas,
  MARCAS_CONVERSION,
  sugerirPrefijo,
  type FilaLista,
  type Hoja,
  type Pista,
  type ReglaLista,
  type Rol,
} from "./lista-marca";
import { cargarLista, guardarReglaLista, resolverLista, type Cargadas, type FilaCarga, type ResultadoFila } from "./lista-marca-actions";

const n = (x: number) => x.toLocaleString("es-MX");
const POR_REVISION = 400;
const POR_CARGA = 50;
const VISIBLES = 300;
const NADA: Cargadas = { nuevas: 0, actualizadas: 0, ligadas: 0 };
const campo =
  "h-11 w-full min-w-0 rounded-lg border border-border bg-background px-3 text-base outline-hidden focus-visible:ring-2 focus-visible:ring-ring lg:h-10 lg:text-sm";

const ROLES: { value: Rol; label: string }[] = [
  { value: "sku", label: "Clave de la pieza" },
  { value: "costo", label: "Costo" },
  { value: "nombre", label: "Nombre" },
  ...MARCAS_CONVERSION.map((m) => ({ value: `conv:${m}` as Rol, label: `Conversión: ${m}` })),
  { value: "conv:?", label: "Conversión: no sé la marca" },
  { value: "no", label: "No usar" },
];

type Fase = "reglas" | "revisar" | "cargando" | "listo";
type Vista = "ligada" | "duda" | "sin";
type Pendiente = { sku: string; motivo: string };

/**
 * Catálogo → "Cargar lista de una marca": a supplier's price list as it comes.
 * Rules per sheet → review what each number was linked with → load. Nothing
 * ambiguous is linked by itself, and the equivalencias table is only added to.
 */
export function CargarLista({ reglas, inventarios }: { reglas: Record<string, ReglaLista>; inventarios: { id: string; name: string }[] }) {
  const { getToken } = useAuth();
  // Long runs: keep the session alive per call, as the other importers do.
  const sesion = () => getToken({ skipCache: true });

  const [fase, setFase] = useState<Fase>("reglas");
  const [archivo, setArchivo] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [hojas, setHojas] = useState<Hoja[]>([]);
  const [marca, setMarca] = useState("");
  const [prefijo, setPrefijo] = useState("");
  const [utilidad, setUtilidad] = useState("");
  const [iva, setIva] = useState<"" | "si" | "no">("");
  const [invs, setInvs] = useState<string[]>([]);

  const [filas, setFilas] = useState<FilaLista[]>([]);
  const [aparte, setAparte] = useState<Pendiente[]>([]);
  const [res, setRes] = useState<Map<string, ResultadoFila>>(new Map());
  const [vista, setVista] = useState<Vista>("ligada");
  const [fuera, setFuera] = useState<Set<string>>(new Set());
  const [eleccion, setEleccion] = useState<Map<string, number>>(new Map()); // index, or -1: don't link
  const [nombres, setNombres] = useState<Map<string, string>>(new Map());
  const [hecho, setHecho] = useState<{ n: number; total: number }>({ n: 0, total: 0 });
  const [fin, setFin] = useState<Cargadas | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (fase !== "cargando" || error) return;
    const aviso = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [fase, error]);

  const marcaFinal = marca.trim().replace(/\s+/g, " ").toUpperCase();
  const pct = Number(utilidad.replace(",", "."));
  const pctOk = utilidad.trim() !== "" && pct >= 0 && pct <= 500;

  function aplicarRegla(r: ReglaLista, hs: Hoja[]) {
    setPrefijo(r.prefijo);
    setUtilidad(String(r.utilidad));
    setIva(r.costoConIva ? "si" : "no");
    setInvs(r.inventarios.filter((id) => inventarios.some((i) => i.id === id)));
    setHojas(
      hs.map((h) => {
        const g = r.hojas[h.nombre];
        return g ? { ...h, prefijoDe: g.prefijoDe, roles: h.roles.map((rol, i) => g.roles[h.encabezados[i]] ?? rol) } : h;
      }),
    );
  }

  async function leer(file: File) {
    setOcupado("Leyendo el Excel…");
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const hs = leerHojas(
        wb.SheetNames.map((nombre) => ({
          nombre,
          grid: XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[nombre], { header: 1, defval: null, raw: true }),
        })),
      );
      if (!hs.length) throw new Error('No encontré una hoja con columna "SKU" (o "Clave", "Código") y costo o conversión.');
      const sugerida = sugerirPrefijo(hs);
      setArchivo(file.name);
      setHojas(hs);
      setMarca(sugerida);
      setPrefijo(sugerida);
      const r = reglas[sugerida];
      if (r) aplicarRegla(r, hs);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo leer el Excel");
    } finally {
      setOcupado(null);
    }
  }

  function cambiarMarca(v: string) {
    setMarca(v);
    const r = reglas[v.trim().toUpperCase()];
    if (r) aplicarRegla(r, hojas);
  }

  const cambiarHoja = (i: number, p: Partial<Hoja>) => setHojas((hs) => hs.map((h, j) => (j === i ? { ...h, ...p } : h)));

  const usadas = hojas.filter((h) => h.usar);
  const faltaCol = usadas.find((h) => !h.roles.includes("sku") || !h.roles.includes("costo"));
  const repetida = usadas.find((h) => (["sku", "costo", "nombre"] as Rol[]).some((r) => h.roles.filter((x) => x === r).length > 1));
  const listoParaRevisar = Boolean(marcaFinal && pctOk && iva && invs.length && usadas.length && !faltaCol && !repetida);

  async function resolver(fs: { sku: string; pistas: Pista[] }[]): Promise<ResultadoFila[]> {
    const out: ResultadoFila[] = [];
    for (let i = 0; i < fs.length; i += POR_REVISION) {
      setOcupado(`Buscando conversiones… ${n(Math.min(i + POR_REVISION, fs.length))} de ${n(fs.length)}`);
      await sesion();
      out.push(...unwrap(await resolverLista(marcaFinal, fs.slice(i, i + POR_REVISION).map(({ sku, pistas }) => ({ sku, pistas })))));
    }
    return out;
  }

  async function revisar() {
    const { filas: fs, repetidas, sinCosto } = leerFilas(hojas, { prefijo, utilidad: pct, costoConIva: iva === "si" });
    if (!fs.length) return void toast.error("No hay renglones con clave y costo");
    setOcupado("Buscando conversiones…");
    try {
      const r = await resolver(fs);
      const ajenas = new Map(r.flatMap((x) => (x.deOtra ? [[x.sku, x.deOtra] as const] : [])));
      setFilas(fs.filter((f) => !ajenas.has(f.sku)));
      setAparte([
        ...[...ajenas].map(([sku, otra]) => ({ sku, motivo: `Esa clave ya existe con la marca ${otra}` })),
        ...repetidas.map((sku) => ({ sku, motivo: "Repetida en la lista: se usó la primera" })),
        ...sinCosto.map((sku) => ({ sku, motivo: "Sin costo" })),
      ]);
      setRes(new Map(r.map((x) => [x.sku, x])));
      setFuera(new Set());
      setEleccion(new Map());
      setNombres(new Map());
      setVista("ligada");
      setFase("revisar");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo revisar la lista");
    } finally {
      setOcupado(null);
    }
  }

  // A number typed by hand for a part the list couldn't link.
  async function ligarAMano(sku: string, clave: string) {
    if (!clave.trim()) return;
    try {
      const [r] = unwrap(await resolverLista(marcaFinal, [{ sku, pistas: [{ marca: null, clave: clave.trim() }] }]));
      if (r.estado === "sin") return void toast.error(`${clave.trim()} no está en la tabla ni en el catálogo`);
      setRes((m) => new Map(m).set(sku, r));
      toast.success(r.estado === "ligada" ? `${sku} se liga con ${r.opciones[0].pistas[0]}` : `${sku}: elige cuál en "Por revisar"`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo buscar");
    }
  }

  const grupos = useMemo(() => {
    const g: Record<Vista, FilaLista[]> = { ligada: [], duda: [], sin: [] };
    for (const f of filas) g[res.get(f.sku)?.estado ?? "sin"].push(f);
    return g;
  }, [filas, res]);

  const porCargar = useMemo(() => {
    const out: FilaCarga[] = [];
    for (const f of filas) {
      const r = res.get(f.sku);
      if (!r || fuera.has(f.sku)) continue;
      const i = r.estado === "ligada" ? 0 : r.estado === "duda" ? eleccion.get(f.sku) : -1;
      if (i === undefined) continue; // undecided: stays out
      const o = r.opciones[i];
      out.push({
        sku: f.sku,
        nombre: nombres.get(f.sku)?.trim() || f.nombre,
        costo: f.costo,
        precio: f.precio,
        ancla: o ? { marca: o.marca, clave: o.clave } : null,
      });
    }
    return out;
  }, [filas, res, fuera, eleccion, nombres]);

  // `previo`: what already went in when a retry picks up at `desde`.
  async function cargar(desde = 0, previo: Cargadas = NADA) {
    setFase("cargando");
    setError(null);
    const total = { ...previo };
    try {
      await sesion();
      unwrap(
        await guardarReglaLista(marcaFinal, {
          prefijo: prefijo.trim().toUpperCase(),
          utilidad: pct,
          costoConIva: iva === "si",
          inventarios: invs,
          hojas: Object.fromEntries(
            hojas.map((h) => [h.nombre, { prefijoDe: h.prefijoDe, roles: Object.fromEntries(h.encabezados.map((e, i) => [e, h.roles[i]])) }]),
          ),
        }),
      );
      for (let i = desde; i < porCargar.length; i += POR_CARGA) {
        setHecho({ n: i, total: porCargar.length });
        setFin({ ...total });
        await sesion();
        const r = unwrap(await cargarLista(marcaFinal, invs, porCargar.slice(i, i + POR_CARGA)));
        total.nuevas += r.nuevas;
        total.actualizadas += r.actualizadas;
        total.ligadas += r.ligadas;
      }
      setFin(total);
      setFase("listo");
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : "Se cortó la conexión");
    }
  }

  const cargadas = useMemo(() => new Set(porCargar.map((f) => f.sku)), [porCargar]);
  const pendientes: Pendiente[] = [
    ...filas
      .filter((f) => !cargadas.has(f.sku) || res.get(f.sku)?.estado === "sin")
      .map((f) => ({ sku: f.sku, motivo: fuera.has(f.sku) ? "Desmarcada" : (res.get(f.sku)?.motivo ?? "") })),
    ...aparte,
  ];

  async function descargarPendientes() {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pendientes.map((p) => ({ SKU: p.sku, Motivo: p.motivo }))), "Pendientes");
    XLSX.writeFile(wb, `pendientes-${marcaFinal}.xlsx`);
  }

  const alternar = (sku: string) =>
    setFuera((s) => {
      const x = new Set(s);
      if (x.has(sku)) x.delete(sku);
      else x.add(sku);
      return x;
    });

  const nombreInvs = inventarios.filter((i) => invs.includes(i.id)).map((i) => i.name).join(" y ");
  const ejemplo = pctOk && iva ? cuentas(10000, { prefijo, utilidad: pct, costoConIva: iva === "si" }).precio : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/catalogo" className="text-sm">← Catálogo</Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">Cargar lista de una marca</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {fase === "reglas"
              ? "La lista del proveedor, tal como llega. Da de alta, pone precio y liga conversiones."
              : `${marcaFinal} · ${nombreInvs} · costo + ${utilidad}%`}
          </p>
        </div>
        <Pasos actual={fase === "reglas" ? 0 : fase === "listo" ? 2 : 1} />
      </div>

      {fase === "reglas" && (
        <>
          <label className="flex cursor-pointer flex-wrap items-center gap-3 rounded-xl border border-dashed border-border bg-background p-4 focus-within:ring-2 focus-within:ring-ring hover:bg-muted/40">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-800"><FileSpreadsheet className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">{archivo ?? "Elige el Excel de la marca (.xls o .xlsx)"}</span>
              <span className="block text-xs text-muted-foreground">
                {hojas.length ? `${hojas.length} ${hojas.length === 1 ? "hoja" : "hojas"} · ${n(hojas.reduce((s, h) => s + h.filas.length, 0))} renglones` : "Columnas: SKU, costo y sus conversiones"}
              </span>
            </span>
            <input
              type="file"
              accept=".xls,.xlsx"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void leer(f);
              }}
            />
            <span className="inline-flex h-10 items-center rounded-lg border border-border px-4 text-sm font-medium">{archivo ? "Cambiar archivo" : "Elegir archivo"}</span>
          </label>

          {hojas.length > 0 && (
            <>
              <section className="rounded-xl border border-border bg-background p-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Campo label="Marca"><Input value={marca} onChange={(e) => cambiarMarca(e.target.value)} placeholder="ACP" /></Campo>
                  <Campo label="Utilidad sobre el costo (%)"><Input value={utilidad} onChange={(e) => setUtilidad(e.target.value)} inputMode="decimal" placeholder="25" /></Campo>
                  <Campo label="¿El costo ya trae IVA?">
                    <select className={campo} value={iva} onChange={(e) => setIva(e.target.value as typeof iva)}>
                      <option value="">Elige…</option>
                      <option value="si">Sí, ya trae IVA</option>
                      <option value="no">No, sumarle 16%</option>
                    </select>
                  </Campo>
                  <fieldset>
                    <legend className="mb-1 text-xs font-medium text-muted-foreground">Almacenes</legend>
                    <div className="flex flex-wrap gap-x-4">
                      {inventarios.map((i) => (
                        <label key={i.id} className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-brand"
                            checked={invs.includes(i.id)}
                            onChange={() => setInvs((v) => (v.includes(i.id) ? v.filter((x) => x !== i.id) : [...v, i.id]))}
                          />
                          {i.name}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  {ejemplo !== null && <>Costo $100.00 → precio <b className="text-foreground">{formatMXN(ejemplo)}</b>. </>}
                  Lo nuevo entra con 0 piezas; lo que ya existe solo cambia costo y precio en los almacenes que elijas.
                </p>
              </section>

              <div className="grid gap-4 xl:grid-cols-2">
                {hojas.map((h, i) => (
                  <HojaRegla key={h.nombre} hoja={h} prefijo={prefijo} onPrefijo={setPrefijo} onCambio={(p) => cambiarHoja(i, p)} />
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-3">
                <p className="mr-auto text-xs text-muted-foreground">
                  {faltaCol
                    ? `A la hoja ${faltaCol.nombre} le falta decir cuál columna es la clave o el costo.`
                    : repetida
                      ? `La hoja ${repetida.nombre} tiene dos columnas con el mismo uso.`
                      : "Las reglas se guardan por marca: la próxima lista ya las trae."}
                </p>
                {ocupado && <span className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> {ocupado}</span>}
                <Button variant="brand" size="lg" disabled={!listoParaRevisar || Boolean(ocupado)} onClick={() => void revisar()}>Revisar lista</Button>
              </div>
            </>
          )}
          {ocupado && !hojas.length && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> {ocupado}</p>}
        </>
      )}

      {fase === "revisar" && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi n={filas.length} label="piezas en la lista" />
            <Kpi n={grupos.ligada.length} label="ligadas solas" className="text-emerald-700" />
            <Kpi n={grupos.duda.length} label="por revisar" className="text-amber-700" />
            <Kpi n={grupos.sin.length} label="sin conversión" />
          </div>

          <div role="group" aria-label="Ver" className="inline-flex max-w-full flex-wrap rounded-lg bg-muted p-0.5">
            {([["ligada", "Ligadas"], ["duda", "Por revisar"], ["sin", "Sin conversión"]] as const).map(([k, l]) => (
              <button
                key={k}
                type="button"
                aria-pressed={vista === k}
                onClick={() => setVista(k)}
                className={cn("h-10 cursor-pointer rounded-md px-3 text-sm", vista === k ? "bg-background font-semibold shadow-sm" : "text-muted-foreground")}
              >
                {l} · {n(grupos[k].length)}
              </button>
            ))}
          </div>

          {vista === "ligada" && (
            <Tabla cab={["", "Clave", "Es la misma que", "Nombre que hereda", "Carros", "Costo", "Precio"]} num={[4, 5, 6]}>
              {grupos.ligada.slice(0, VISIBLES).map((f) => {
                const r = res.get(f.sku)!;
                const o = r.opciones[0];
                return (
                  <tr key={f.sku} className="border-t border-border/70">
                    <Palomita sku={f.sku} fuera={fuera} onCambio={alternar} />
                    <td className="px-2 py-2 font-mono text-xs font-semibold whitespace-nowrap">{f.sku}</td>
                    <td className="px-2 text-xs text-muted-foreground">
                      {r.yaLigada ? "Ya estaba ligada" : o.pistas.join(" · ")}
                    </td>
                    <td className="max-w-96 px-2">{f.nombre || o.nombre || <span className="text-amber-700">Sin nombre: queda con su clave</span>}</td>
                    <td className="px-2 text-right tabular-nums">{o.carros || "—"}</td>
                    <td className="px-2 text-right font-mono text-xs text-muted-foreground">{formatMXN(f.costo)}</td>
                    <Precio f={f} r={r} invs={invs} />
                  </tr>
                );
              })}
            </Tabla>
          )}

          {vista === "duda" && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Un número que existe en varias marcas, o pistas que apuntan a piezas distintas. Lo que no elijas no se carga.
              </p>
              {grupos.duda.slice(0, VISIBLES).map((f) => {
                const r = res.get(f.sku)!;
                const sel = eleccion.get(f.sku);
                const opciones = [
                  ...r.opciones.map((o, i) => ({ i, t: o.pistas.join(" · "), d: [o.nombre || "Sin nombre", o.carros ? `${o.carros} carros` : ""].filter(Boolean).join(" · ") })),
                  { i: -1, t: "No ligar", d: "Se carga con precio, sin conversión" },
                ];
                return (
                  <fieldset key={f.sku} className="rounded-xl border border-border bg-background p-4">
                    <legend className="sr-only">{f.sku}</legend>
                    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-sm"><b className="font-mono">{f.sku}</b> <span className="text-muted-foreground">{f.hoja} · {formatMXN(f.precio)}</span></span>
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">{r.motivo}</span>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {opciones.map((o) => (
                        <label key={o.i} className={cn("flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm", sel === o.i ? "border-brand bg-brand/10" : "border-border hover:bg-muted/40")}>
                          <input
                            type="radio"
                            name={`duda-${f.sku}`}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-brand"
                            checked={sel === o.i}
                            onChange={() => setEleccion((m) => new Map(m).set(f.sku, o.i))}
                          />
                          <span className="min-w-0"><b>{o.t}</b><span className="block text-xs text-muted-foreground">{o.d}</span></span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                );
              })}
              {!grupos.duda.length && <p className="rounded-xl border border-border bg-background p-6 text-center text-sm text-muted-foreground">Nada por revisar.</p>}
            </div>
          )}

          {vista === "sin" && (
            <>
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                Sin conversión ni nombre, la pieza se llama como su clave y no sale al buscar por vehículo. Escribe uno, o desmárcala.
              </p>
              <Tabla cab={["", "Clave", "Hoja", "Por qué", "Ligar con", "Nombre", "Precio"]} num={[6]}>
                {grupos.sin.slice(0, VISIBLES).map((f) => {
                  const r = res.get(f.sku)!;
                  return (
                    <tr key={f.sku} className="border-t border-border/70">
                      <Palomita sku={f.sku} fuera={fuera} onCambio={alternar} />
                      <td className="px-2 py-2 font-mono text-xs font-semibold whitespace-nowrap">{f.sku}</td>
                      <td className="px-2 text-xs text-muted-foreground">{f.hoja}</td>
                      <td className="px-2 text-xs text-muted-foreground">{r.motivo}</td>
                      <td className="px-2 py-1.5">
                        <Input
                          aria-label={`Conversión de ${f.sku}`}
                          placeholder="Clave equivalente"
                          className="min-w-36"
                          onBlur={(e) => void ligarAMano(f.sku, e.target.value)}
                          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <Input
                          aria-label={`Nombre de ${f.sku}`}
                          placeholder={f.nombre || "Nombre de la pieza"}
                          className="min-w-44"
                          value={nombres.get(f.sku) ?? ""}
                          onChange={(e) => setNombres((m) => new Map(m).set(f.sku, e.target.value))}
                        />
                      </td>
                      <Precio f={f} r={r} invs={invs} />
                    </tr>
                  );
                })}
              </Tabla>
            </>
          )}
          {grupos[vista].length > VISIBLES && <p className="text-xs text-muted-foreground">Mostrando {VISIBLES} de {n(grupos[vista].length)}.</p>}
          {aparte.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {n(aparte.length)} renglones no entran (repetidos, sin costo o con la clave de otra marca): {aparte.slice(0, 8).map((p) => p.sku).join(", ")}{aparte.length > 8 && "…"}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <p className="mr-auto max-w-xl text-xs text-muted-foreground">
              Heredan nombre, sistema y carros de su equivalente. Las conversiones se agregan: lo ya cargado no se borra.
            </p>
            <Button variant="ghost" size="lg" onClick={() => setFase("reglas")}>Regresar</Button>
            <Button variant="brand" size="lg" disabled={!porCargar.length} onClick={() => void cargar()}>Cargar {n(porCargar.length)} piezas</Button>
          </div>
        </>
      )}

      {fase === "cargando" && (
        <section className="mx-auto max-w-md space-y-3 rounded-xl border border-border bg-background p-5 text-sm">
          {error ? (
            <>
              <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-5 w-5 text-red-600" /> La carga se detuvo en {n(hecho.n)} de {n(hecho.total)}</p>
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-900 dark:bg-red-950/40 dark:text-red-200">{error}. Lo que ya entró queda guardado; reintentar no duplica nada.</p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setFase("revisar")}>Regresar</Button>
                <Button onClick={() => void cargar(hecho.n, fin ?? NADA)}>Reintentar</Button>
              </div>
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 font-semibold"><Loader2 className="h-5 w-5 animate-spin text-brand" /> Cargando {n(hecho.n)} de {n(hecho.total)}</p>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${hecho.total ? Math.max(2, Math.round((hecho.n / hecho.total) * 100)) : 2}%` }} />
              </div>
              <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">No cierres ni recargues esta pestaña hasta que termine.</p>
            </>
          )}
        </section>
      )}

      {fase === "listo" && fin && (
        <>
          <section className="flex flex-col items-center gap-2 rounded-xl border border-border bg-background p-6 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="h-6 w-6" strokeWidth={3} /></span>
            <h2 className="text-lg font-semibold">La lista de {marcaFinal} quedó cargada</h2>
            <p className="max-w-lg text-sm text-muted-foreground">Ya se puede buscar por su clave o por cualquier número de su conversión, y por carro las que heredaron carros.</p>
          </section>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi n={fin.nuevas} label="piezas dadas de alta" />
            <Kpi n={fin.actualizadas} label="ya existían: costo y precio" />
            <Kpi n={fin.ligadas} label="con conversión" className="text-emerald-700" />
            <Kpi n={pendientes.length} label="pendientes" className="text-amber-700" />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {pendientes.length > 0 && <Button variant="secondary" size="lg" onClick={() => void descargarPendientes()}>Descargar las pendientes</Button>}
            <Button asChild variant="brand" size="lg"><Link href="/catalogo">Ir a Catálogo</Link></Button>
          </div>
        </>
      )}
    </div>
  );
}

function HojaRegla({ hoja, prefijo, onPrefijo, onCambio }: { hoja: Hoja; prefijo: string; onPrefijo: (v: string) => void; onCambio: (p: Partial<Hoja>) => void }) {
  const iSku = hoja.roles.indexOf("sku");
  const ej = iSku >= 0 ? hoja.ejemplos[iSku].toUpperCase() : "";
  const p = prefijo.trim().toUpperCase();
  const sinPrefijo = p && ej.startsWith(p) ? ej.slice(p.length).replace(/^[-\s]+/, "") : null;
  return (
    <section className={cn("rounded-xl border border-border bg-background p-4", !hoja.usar && "opacity-60")}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Hoja {hoja.nombre} <span className="text-sm font-normal text-muted-foreground">· {n(hoja.filas.length)} renglones</span></h2>
        <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4 accent-brand" checked={hoja.usar} onChange={(e) => onCambio({ usar: e.target.checked })} />
          Cargar esta hoja
        </label>
      </div>
      <div className="divide-y divide-border">
        {hoja.encabezados.map((h, i) =>
          h || hoja.ejemplos[i] ? (
            <div key={i} className="grid grid-cols-2 items-center gap-x-3 gap-y-1 py-2 sm:grid-cols-[1fr_1fr_1.4fr]">
              <b className="min-w-0 truncate text-sm" title={h}>{h || "(sin título)"}</b>
              <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{hoja.ejemplos[i]}</span>
              <select
                aria-label={`Qué es ${h}`}
                className={cn(campo, "col-span-2 sm:col-span-1")}
                value={hoja.roles[i]}
                onChange={(e) => onCambio({ roles: hoja.roles.map((r, j) => (j === i ? (e.target.value as Rol) : r)) })}
              >
                {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
            </div>
          ) : null,
        )}
      </div>
      <div className={cn("mt-3 rounded-lg p-3 text-sm", hoja.prefijoDe ? "bg-brand/10" : "bg-muted/60")}>
        <label className="flex min-h-8 cursor-pointer items-center gap-2 font-medium">
          <input type="checkbox" className="h-4 w-4 shrink-0 accent-brand" checked={hoja.prefijoDe !== null} onChange={(e) => onCambio({ prefijoDe: e.target.checked ? "SYD" : null })} />
          El SKU sin “{p || "prefijo"}” es el número de otra marca
        </label>
        {hoja.prefijoDe && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span>Quitar</span>
            <Input aria-label="Prefijo" value={prefijo} onChange={(e) => onPrefijo(e.target.value)} className="w-24" />
            <span>y es de</span>
            <select aria-label="Marca del número" className={cn(campo, "w-auto")} value={hoja.prefijoDe} onChange={(e) => onCambio({ prefijoDe: e.target.value })}>
              {MARCAS_CONVERSION.map((m) => <option key={m}>{m}</option>)}
            </select>
            <span className="text-xs text-muted-foreground">
              {sinPrefijo ? `${ej} se liga con ${hoja.prefijoDe} ${sinPrefijo}` : "El primer SKU no empieza así"}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

function Pasos({ actual }: { actual: number }) {
  return (
    <ol className="flex flex-wrap gap-4 text-sm">
      {["Archivo y reglas", "Revisar", "Listo"].map((t, i) => (
        <li key={t} aria-current={i === actual ? "step" : undefined} className={cn("flex items-center gap-2", i === actual ? "font-semibold" : "text-muted-foreground")}>
          <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold", i < actual ? "bg-emerald-600 text-white" : i === actual ? "bg-brand text-brand-foreground" : "bg-muted")}>
            {i < actual ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
          </span>
          {t}
        </li>
      ))}
    </ol>
  );
}

function Campo({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function Kpi({ n: valor, label, className }: { n: number; label: string; className?: string }) {
  return (
    <div className="rounded-xl border border-border bg-background px-4 py-3">
      <div className={cn("text-2xl font-bold tabular-nums", className)}>{n(valor)}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

function Tabla({ cab, num, children }: { cab: string[]; num: number[]; children: React.ReactNode[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-background">
      <table className="w-full min-w-[820px] text-sm">
        <thead className="bg-muted/50 text-left text-xs font-semibold text-muted-foreground">
          <tr>{cab.map((c, i) => <th key={i} className={cn("px-2 py-2", i === 0 && "w-10", num.includes(i) && "text-right")}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {children.length ? children : <tr><td colSpan={cab.length} className="px-3 py-6 text-center text-muted-foreground">Nada aquí.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function Palomita({ sku, fuera, onCambio }: { sku: string; fuera: Set<string>; onCambio: (sku: string) => void }) {
  return (
    <td className="px-3 py-2">
      <input type="checkbox" aria-label={`Cargar ${sku}`} checked={!fuera.has(sku)} onChange={() => onCambio(sku)} className="h-4 w-4 accent-brand" />
    </td>
  );
}

/** The new price, and today's where an inventory that will change already has one. */
function Precio({ f, r, invs }: { f: FilaLista; r: ResultadoFila; invs: string[] }) {
  const hoy = [...new Set(r.hoy.filter((h) => invs.includes(h.inventario) && h.precio !== f.precio).map((h) => h.precio))];
  return (
    <td className="px-3 text-right font-mono text-xs whitespace-nowrap">
      {hoy.map((p) => <span key={p} className="mr-2 text-muted-foreground line-through">{formatMXN(p)}</span>)}
      <b>{formatMXN(f.precio)}</b>
    </td>
  );
}
