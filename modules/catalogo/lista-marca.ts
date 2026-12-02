import { claves, compactar, marcaDeEncabezado } from "./equivalencias-excel";

// "Cargar lista de una marca": a supplier's price list with conversions (ACP's
// file: one sheet per system, SKU | CONVERSION GROB | COSTO). Pure, so
// scripts/test-lista-marca.ts can pin the rules. Approved mockup:
// https://claude.ai/artifact/YA2KAnMuGYxNAAzR4roP51
//
// Two kinds of clue say which part a number is: a conversion column (of a known
// brand, or of none: then every brand is searched), and "the SKU without its
// prefix is the SYD number", which holds for ACP's suspension and NOT for its
// shock absorbers, so it is set per sheet.

/** Brands a conversion column can belong to; `conv:?` is "I don't know whose". */
export const MARCAS_CONVERSION = ["GROB", "SYD", "YOKOMITSU", "BASLO"] as const;

export type Rol = "sku" | "costo" | "nombre" | "no" | `conv:${string}`;

export type Hoja = {
  nombre: string;
  encabezados: string[];
  ejemplos: string[];
  roles: Rol[];
  filas: unknown[][];
  usar: boolean;
  /** The brand whose number is the SKU without the prefix; null = rule off. */
  prefijoDe: string | null;
};

export type Pista = { marca: string | null; clave: string };
export type FilaLista = { sku: string; hoja: string; nombre: string; costo: number; precio: number; pistas: Pista[] };

const norm = (v: unknown) =>
  String(v ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

const SKU = /^(sku|clave|codigo|clave de articulo|numero de parte|no\.? de parte)$/;

export function rolDeEncabezado(h: unknown): Rol {
  const t = norm(h);
  if (!t) return "no";
  if (SKU.test(t)) return "sku";
  if (/^(costo|costo unitario|precio costo|costo con iva)$/.test(t)) return "costo";
  if (/^(nombre|descripcion|producto|articulo)$/.test(t)) return "nombre";
  const conv = /conver|equival|cruce|interc/.test(t);
  const marca = marcaDeEncabezado(t.replace(/conversion(es)?|equivalencias?|equivalente|cruces?|intercambios?/g, " "));
  if (marca && (MARCAS_CONVERSION as readonly string[]).includes(marca)) return `conv:${marca}`;
  return conv ? "conv:?" : "no";
}

/** The sheets that have a SKU and something else we use; covers and notes are skipped. */
export function leerHojas(hojas: { nombre: string; grid: unknown[][] }[]): Hoja[] {
  const out: Hoja[] = [];
  for (const { nombre, grid } of hojas) {
    const cab = grid.slice(0, 15).findIndex((r) => {
      const roles = r.map(rolDeEncabezado);
      return roles.includes("sku") && roles.some((x) => x !== "sku" && x !== "no");
    });
    if (cab < 0) continue;
    const encabezados = grid[cab].map((c) => String(c ?? "").replace(/\s+/g, " ").trim());
    // One column per role: a second "costo" stays unused until the owner picks it.
    const vistos = new Set<Rol>();
    const roles = encabezados.map((h): Rol => {
      const r = rolDeEncabezado(h);
      if ((r === "sku" || r === "costo" || r === "nombre") && vistos.has(r)) return "no";
      vistos.add(r);
      return r;
    });
    const filas = grid.slice(cab + 1).filter((r) => r.some((c) => String(c ?? "").trim() !== ""));
    const ejemplos = encabezados.map((_, i) => String(filas.find((r) => String(r[i] ?? "").trim() !== "")?.[i] ?? "").trim());
    out.push({ nombre, encabezados, ejemplos, roles, filas, usar: true, prefijoDe: null });
  }
  return out;
}

const skuDe = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toUpperCase();

/** The letters every SKU of the list starts with: "ACP". */
export function sugerirPrefijo(hojas: Hoja[]): string {
  const skus = hojas.flatMap((h) => {
    const i = h.roles.indexOf("sku");
    return i < 0 ? [] : h.filas.map((r) => skuDe(r[i])).filter(Boolean);
  });
  if (skus.length < 2) return "";
  let p = /^[A-Z]*/.exec(skus[0])![0];
  for (const s of skus) while (p && !s.startsWith(p)) p = p.slice(0, -1);
  return p.length >= 2 ? p : "";
}

/** Pesos in a cell (625.494736, "$1,326.61") → centavos. */
export function centavosDe(v: unknown): number {
  const x = typeof v === "number" ? v : Number(String(v ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(x) && x > 0 ? Math.round(x * 100) : 0;
}

export type Cuentas = { prefijo: string; utilidad: number; costoConIva: boolean };

/** Cost the shop pays (IVA in) and sale price: cost plus the markup on it. */
export function cuentas(costoLista: number, { utilidad, costoConIva }: Cuentas): { costo: number; precio: number } {
  const bruto = costoConIva ? costoLista : costoLista * 1.16;
  return { costo: Math.round(bruto), precio: Math.round(bruto * (1 + utilidad / 100)) };
}

export function leerFilas(hojas: Hoja[], c: Cuentas): { filas: FilaLista[]; repetidas: string[]; sinCosto: string[] } {
  const filas: FilaLista[] = [];
  const vistos = new Set<string>();
  const repetidas: string[] = [];
  const sinCosto: string[] = [];
  const prefijo = c.prefijo.trim().toUpperCase();
  for (const h of hojas) {
    if (!h.usar) continue;
    const iSku = h.roles.indexOf("sku");
    const iCosto = h.roles.indexOf("costo");
    const iNombre = h.roles.indexOf("nombre");
    if (iSku < 0 || iCosto < 0) continue;
    for (const r of h.filas) {
      const sku = skuDe(r[iSku]);
      if (compactar(sku) === "") continue;
      const llave = compactar(sku);
      if (vistos.has(llave)) {
        repetidas.push(sku);
        continue;
      }
      vistos.add(llave);
      const lista = centavosDe(r[iCosto]);
      if (!lista) {
        sinCosto.push(sku);
        continue;
      }
      const pistas: Pista[] = [];
      if (h.prefijoDe && prefijo && sku.startsWith(prefijo)) {
        const clave = sku.slice(prefijo.length).replace(/^[-\s]+/, "");
        if (compactar(clave)) pistas.push({ marca: h.prefijoDe, clave });
      }
      h.roles.forEach((rol, i) => {
        if (!rol.startsWith("conv:")) return;
        const marca = rol === "conv:?" ? null : rol.slice(5);
        for (const clave of claves(r[i])) pistas.push({ marca, clave });
      });
      filas.push({
        sku,
        hoja: h.nombre,
        nombre: iNombre < 0 ? "" : String(r[iNombre] ?? "").replace(/\s+/g, " ").trim(),
        ...cuentas(lista, c),
        pistas,
      });
    }
  }
  return { filas, repetidas, sinCosto };
}

// ---------------------------------------------------------------------------

/** A number that exists: in the equivalencias table, or only as a product's SKU (grupo "sku:…"). */
export type NodoTabla = { marca: string; clave: string; grupo: string };
export type Opcion = NodoTabla & { pistas: string[] };
export type Estado = "ligada" | "duda" | "sin";
export type Clasificada = { estado: Estado; opciones: Opcion[]; yaLigada: boolean; motivo: string };

const texto = (p: Pista) => (p.marca ? `${p.marca} ${p.clave}` : p.clave);

/**
 * Which part a row is. Every clue that lands must land on the same group;
 * clues that disagree (left arm by SYD, right arm by Grob) and numbers that
 * are two brands' different parts are the owner's call.
 */
export function clasificar(
  fila: { sku: string; pistas: Pista[] },
  marcaLista: string,
  buscar: (compacta: string) => NodoTabla[],
): Clasificada {
  const propio = buscar(compactar(fila.sku)).find((n) => n.marca === marcaLista);
  if (propio) return { estado: "ligada", opciones: [{ ...propio, pistas: [texto(propio)] }], yaLigada: true, motivo: "Ya estaba ligada" };

  const porGrupo = new Map<string, Opcion>();
  let firme = false; // some clue other than a short number of unknown brand
  for (const p of fila.pistas) {
    const c = compactar(p.clave);
    for (const n of buscar(c).filter((n) => (p.marca ? n.marca === p.marca : n.marca !== marcaLista))) {
      const ya = porGrupo.get(n.grupo);
      const t = `${n.marca} ${n.clave}`;
      if (!ya) porGrupo.set(n.grupo, { ...n, pistas: [t] });
      else if (!ya.pistas.includes(t)) ya.pistas.push(t);
      // ponytail: under 5 characters of no stated brand coincide by chance
      // (8326 is a shock absorber here and a transmission mount at Eagle).
      if (p.marca || c.length >= 5) firme = true;
    }
  }
  const opciones = [...porGrupo.values()];
  if (opciones.length === 1 && firme) return { estado: "ligada", opciones, yaLigada: false, motivo: "" };
  if (opciones.length === 1) return { estado: "duda", opciones, yaLigada: false, motivo: "Número corto y sin marca: puede ser coincidencia" };
  if (opciones.length > 1) return { estado: "duda", opciones, yaLigada: false, motivo: `Apunta a ${opciones.length} piezas distintas` };
  return {
    estado: "sin",
    opciones: [],
    yaLigada: false,
    motivo: fila.pistas.length ? `${fila.pistas.map(texto).join(", ")} no está en la tabla` : "La lista no trae conversión",
  };
}

export type TagPieza = { tag_id: string; condicion: string | null; cilindrada: string | null };
export type Candidata = {
  sku: string;
  name: string;
  brand: string | null;
  familia: string | null;
  sistema: string | null;
  descripcion: string | null;
  tags: TagPieza[];
};
export type Herencia = { nombre: string; familia: string | null; sistema: string | null; descripcion: string | null; tags: TagPieza[] };

const conNombre = (p: { sku: string; name: string }) => p.name.trim() !== "" && compactar(p.name) !== compactar(p.sku);

/**
 * What the new part takes from its equivalents: the Grob one's name if it has
 * one, else the one with more cars; the cars of that same part, else of the
 * one that has most. A part sits in several inventories: its rows count as one.
 */
export function heredar(productos: Candidata[], esGrob: (sku: string) => boolean): Herencia | null {
  const piezas = new Map<string, Candidata>();
  for (const p of productos) {
    const ya = piezas.get(p.sku);
    if (!ya) {
      piezas.set(p.sku, { ...p, tags: [...p.tags] });
      continue;
    }
    if (!conNombre(ya) && conNombre(p)) ya.name = p.name;
    ya.familia ??= p.familia;
    ya.sistema ??= p.sistema;
    ya.descripcion ??= p.descripcion;
    for (const t of p.tags) if (!ya.tags.some((x) => x.tag_id === t.tag_id)) ya.tags.push(t);
  }
  const orden = [...piezas.values()].sort(
    (a, b) =>
      Number(conNombre(b)) - Number(conNombre(a)) ||
      Number(esGrob(b.sku)) - Number(esGrob(a.sku)) ||
      b.tags.length - a.tags.length ||
      a.sku.localeCompare(b.sku),
  );
  const d = orden[0];
  if (!d) return null;
  const tags = d.tags.length ? d.tags : orden.reduce((m, p) => (p.tags.length > m.length ? p.tags : m), [] as TagPieza[]);
  return {
    nombre: conNombre(d) ? d.name.trim() : "",
    familia: d.familia,
    sistema: d.sistema ?? orden.find((p) => p.sistema)?.sistema ?? null,
    descripcion: d.descripcion,
    tags,
  };
}

/** What the owner set for a brand, kept so next month's list comes set up. */
export type ReglaLista = {
  prefijo: string;
  utilidad: number;
  costoConIva: boolean;
  inventarios: string[];
  hojas: Record<string, { prefijoDe: string | null; roles: Record<string, Rol> }>;
};
