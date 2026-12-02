"use server";

import { updateTag } from "next/cache";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { assertPermiso } from "@/lib/auth/profile";
import { attempt, type ActionResult } from "@/lib/errors";
import { MARCA } from "@/lib/marca";
import { compactar } from "./equivalencias-excel";
import { clasificar, heredar, type Candidata, type Herencia, type NodoTabla, type Pista, type ReglaLista } from "./lista-marca";

// Catálogo → "Cargar lista de una marca". The browser reads the Excel
// (lista-marca.ts); these find which part each number is and then load it, in
// slices. Every step can be repeated: what exists is updated, never doubled.

const DB = insforgeAdmin.database;
const POR_LLAMADA = 400;
const PAGINA = 1000; // the API's silent cap per request

async function puede(): Promise<void> {
  if (MARCA.id !== "ruli") throw new Error("Solo para refaccionarias");
  await assertPermiso("inventario_gestionar");
  await assertPermiso("precios_gestionar");
}

const marcaLimpia = (m: string) => m.trim().replace(/\s+/g, " ").toUpperCase();
const trozos = <T,>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));

type Pagina = { data: unknown; error: { message?: string } | null };
/** Every row of a query, past the 1,000 cap. `consulta` must order by a unique key. */
async function todas<T>(consulta: (desde: number, hasta: number) => PromiseLike<Pagina>): Promise<T[]> {
  const out: T[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await consulta(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message ?? "No se pudo leer");
    const filas = (data ?? []) as T[];
    out.push(...filas);
    if (filas.length < PAGINA) return out;
  }
}

/** Nodes of the equivalencias table for these numbers, by compacted number. */
async function nodosDe(compactas: string[]): Promise<Map<string, NodoTabla[]>> {
  const m = new Map<string, NodoTabla[]>();
  for (const parte of trozos([...new Set(compactas)].filter(Boolean), 150)) {
    const filas = await todas<NodoTabla & { compacta: string }>((a, b) =>
      DB.from("equivalencias").select("marca, clave, compacta, grupo").in("compacta", parte).order("id").range(a, b),
    );
    for (const { compacta, ...n } of filas) m.set(compacta, [...(m.get(compacta) ?? []), n]);
  }
  return m;
}

type ProductoClave = { sku: string; brand: string | null; conversion_grupo: string | null };
const marcaDe = (brand: string | null) => marcaLimpia(brand ?? "") || "SIN MARCA";

/** Numbers the table lacks but a product has as its SKU (an Eagle part nobody linked yet). */
async function productosComoNodos(claves: string[]): Promise<Map<string, NodoTabla[]>> {
  const m = new Map<string, NodoTabla[]>();
  for (const parte of trozos([...new Set(claves)], 150)) {
    const filas = await todas<ProductoClave>((a, b) =>
      DB.from("products").select("sku, brand, conversion_grupo").in("sku", parte).order("id").range(a, b),
    );
    for (const p of filas) {
      const c = compactar(p.sku);
      const grupo = p.conversion_grupo ?? `sku:${p.sku}`;
      const ya = m.get(c) ?? [];
      if (!ya.some((n) => n.grupo === grupo)) m.set(c, [...ya, { marca: marcaDe(p.brand), clave: p.sku, grupo }]);
    }
  }
  return m;
}

/** What each group (or unlinked SKU) passes on to a part that joins it. */
async function herencias(grupos: string[]): Promise<Map<string, Herencia>> {
  type Fila = Omit<Candidata, "tags"> & { conversion_grupo: string | null; product_tags: Candidata["tags"] };
  const cols = "sku, name, brand, familia, sistema, descripcion, conversion_grupo, product_tags(tag_id, condicion, cilindrada)";
  const porGrupo = new Map<string, Candidata[]>();
  const meter = (g: string, { product_tags, ...p }: Fila) =>
    porGrupo.set(g, [...(porGrupo.get(g) ?? []), { ...p, tags: product_tags ?? [] }]);

  const unicos = [...new Set(grupos)];
  const grob = new Set<string>();
  for (const parte of trozos(unicos.filter((g) => !g.startsWith("sku:")), 80)) {
    const filas = await todas<Fila>((a, b) => DB.from("products").select(cols).in("conversion_grupo", parte).order("id").range(a, b));
    for (const f of filas) meter(f.conversion_grupo!, f);
    const claves = await todas<{ compacta: string }>((a, b) =>
      DB.from("equivalencias").select("compacta").eq("marca", "GROB").in("grupo", parte).order("id").range(a, b),
    );
    for (const c of claves) grob.add(c.compacta);
  }
  for (const parte of trozos(unicos.filter((g) => g.startsWith("sku:")).map((g) => g.slice(4)), 80)) {
    const filas = await todas<Fila>((a, b) => DB.from("products").select(cols).in("sku", parte).order("id").range(a, b));
    for (const f of filas) meter(`sku:${f.sku}`, f);
  }
  const out = new Map<string, Herencia>();
  for (const [g, ps] of porGrupo) {
    const h = heredar(ps, (sku) => grob.has(compactar(sku)));
    if (h) out.set(g, h);
  }
  return out;
}

export type OpcionFila = { marca: string; clave: string; pistas: string[]; nombre: string; carros: number };
export type ResultadoFila = {
  sku: string;
  estado: "ligada" | "duda" | "sin";
  motivo: string;
  yaLigada: boolean;
  opciones: OpcionFila[];
  /** Price today in each inventory that already has it. */
  hoy: { inventario: string; precio: number }[];
  /** The SKU is already another brand's part: not ours to reprice. */
  deOtra: string | null;
};

/** Which part each row is, without writing anything. */
export async function resolverLista(
  marca: string,
  filas: { sku: string; pistas: Pista[] }[],
): Promise<ActionResult<ResultadoFila[]>> {
  return attempt("resolverLista", async () => {
    await puede();
    if (filas.length > POR_LLAMADA) throw new Error("Demasiadas piezas en una llamada");
    const m = marcaLimpia(marca);
    const tabla = await nodosDe(filas.flatMap((f) => [compactar(f.sku), ...f.pistas.map((p) => compactar(p.clave))]));
    const sinNodo = filas.flatMap((f) => f.pistas).filter((p) => !tabla.has(compactar(p.clave)));
    const sueltos = await productosComoNodos(sinNodo.map((p) => p.clave));
    const buscar = (c: string) => tabla.get(c) ?? sueltos.get(c) ?? [];

    const clas = filas.map((f) => clasificar(f, m, buscar));
    const her = await herencias(clas.flatMap((c) => c.opciones.map((o) => o.grupo)));

    const hoy = new Map<string, ResultadoFila["hoy"]>();
    const deOtra = new Map<string, string>();
    for (const parte of trozos(filas.map((f) => f.sku), 150)) {
      const ps = await todas<{ sku: string; brand: string | null; inventory_id: string; price_cents: number }>((a, b) =>
        DB.from("products").select("sku, brand, inventory_id, price_cents").in("sku", parte).order("id").range(a, b),
      );
      for (const p of ps) {
        hoy.set(p.sku, [...(hoy.get(p.sku) ?? []), { inventario: p.inventory_id, precio: p.price_cents }]);
        if (p.brand && marcaLimpia(p.brand) !== m) deOtra.set(p.sku, p.brand);
      }
    }
    return filas.map((f, i) => ({
      sku: f.sku,
      estado: clas[i].estado,
      motivo: clas[i].motivo,
      yaLigada: clas[i].yaLigada,
      opciones: clas[i].opciones.map((o) => {
        const h = her.get(o.grupo);
        return { marca: o.marca, clave: o.clave, pistas: o.pistas, nombre: h?.nombre ?? "", carros: h?.tags.length ?? 0 };
      }),
      hoy: hoy.get(f.sku) ?? [],
      deOtra: deOtra.get(f.sku) ?? null,
    }));
  });
}

export type FilaCarga = {
  sku: string;
  nombre: string;
  costo: number;
  precio: number;
  /** The number it was found equal to; null = load it unlinked. */
  ancla: { marca: string; clave: string } | null;
};
export type Cargadas = { nuevas: number; actualizadas: number; ligadas: number };

async function refrescar(grupos: string[], compactas: string[]): Promise<void> {
  const { error } = await DB.rpc("equivalencias_refrescar", { p_grupos: grupos, p_compactas: compactas });
  if (error) throw new Error(error.message ?? "No se pudieron ligar los productos");
}

const centavosOk = (n: number) => Number.isInteger(n) && n >= 0 && n < 100_000_000;

/** Create or update one slice, link it, and give it its equivalent's name and cars. */
export async function cargarLista(marca: string, inventarios: string[], filas: FilaCarga[]): Promise<ActionResult<Cargadas>> {
  return attempt("cargarLista", async () => {
    await puede();
    const m = marcaLimpia(marca);
    if (!m || m.length > 40) throw new Error("Escribe la marca");
    if (filas.length > 100) throw new Error("Demasiadas piezas en una llamada");
    if (filas.some((f) => !f.sku || f.sku.length > 80 || !centavosOk(f.costo) || !centavosOk(f.precio) || !f.precio))
      throw new Error("Hay una pieza sin clave o con un precio que no es válido");
    const { data: invs } = await DB.from("inventories").select("id").eq("solo_consulta", false).eq("es_dropship", false);
    const propios = new Set(((invs ?? []) as { id: string }[]).map((i) => i.id));
    if (!inventarios.length || inventarios.some((i) => !propios.has(i))) throw new Error("Elige en qué almacén entra");

    type Existente = { id: string; sku: string; name: string; brand: string | null; inventory_id: string; product_tags: { tag_id: string }[] };
    const existentes = await todas<Existente>((a, b) =>
      DB.from("products").select("id, sku, name, brand, inventory_id, product_tags(tag_id)").in("sku", filas.map((f) => f.sku)).order("id").range(a, b),
    );
    const ajena = existentes.find((p) => p.brand && marcaLimpia(p.brand) !== m);
    if (ajena) throw new Error(`${ajena.sku} ya existe con la marca ${ajena.brand}: vuelve a revisar la lista`);

    // 1. Links. The group is read again here: the client only names a number.
    const tabla = await nodosDe(filas.flatMap((f) => [compactar(f.sku), compactar(f.ancla?.clave ?? "")]));
    const sueltos = await productosComoNodos(
      filas.flatMap((f) => (f.ancla && !tabla.get(compactar(f.ancla.clave))?.some((n) => n.marca === f.ancla!.marca) ? [f.ancla.clave] : [])),
    );
    const grupoDe = new Map<string, string>(); // sku → group
    const porCrear = new Map<string, { grupo: string; marca: string; clave: string; origen: "manual" }>();
    const anclas: { marca: string; clave: string }[] = [];
    const nuevoGrupo = new Map<string, string>();
    for (const f of filas) {
      const propio = tabla.get(compactar(f.sku))?.find((n) => n.marca === m);
      if (propio) {
        grupoDe.set(f.sku, propio.grupo);
        continue;
      }
      if (!f.ancla) continue;
      const c = compactar(f.ancla.clave);
      const enTabla = tabla.get(c)?.find((n) => n.marca === f.ancla!.marca);
      const nodo = enTabla ?? sueltos.get(c)?.find((n) => n.marca === f.ancla!.marca);
      if (!nodo) throw new Error(`${f.ancla.marca} ${f.ancla.clave} ya no existe: vuelve a revisar la lista`);
      let grupo = nodo.grupo;
      if (grupo.startsWith("sku:")) {
        grupo = nuevoGrupo.get(grupo) ?? crypto.randomUUID();
        nuevoGrupo.set(nodo.grupo, grupo);
      }
      grupoDe.set(f.sku, grupo);
      // The anchor becomes 'manual', as linking by hand does: that is what
      // keeps the pair together when the equivalencias Excel is reloaded.
      if (enTabla) anclas.push({ marca: enTabla.marca, clave: enTabla.clave });
      else porCrear.set(`${nodo.marca}|${c}`, { grupo, marca: nodo.marca, clave: nodo.clave, origen: "manual" });
      porCrear.set(`${m}|${compactar(f.sku)}`, { grupo, marca: m, clave: f.sku, origen: "manual" });
    }
    for (const mk of new Set(anclas.map((a) => a.marca))) {
      const { error } = await DB.from("equivalencias")
        .update({ origen: "manual" })
        .eq("marca", mk)
        .in("clave", anclas.filter((a) => a.marca === mk).map((a) => a.clave));
      if (error) throw new Error(error.message ?? "No se pudo ligar");
    }
    if (porCrear.size) {
      const { error } = await DB.from("equivalencias").insert([...porCrear.values()]);
      if (error) throw new Error(error.message ?? "No se pudo ligar");
    }

    // A brand-new group: its anchor product joins first, so it can pass on its
    // name and cars below like any other.
    if (nuevoGrupo.size) await refrescar([...nuevoGrupo.values()], [...porCrear.values()].map((n) => compactar(n.clave)));

    // 2. Products. A slice cut here is picked up by running it again.
    const her = await herencias([...grupoDe.values()]);
    const hereda = (sku: string) => her.get(grupoDe.get(sku) ?? "");
    const enInv = new Map(existentes.map((p) => [`${p.inventory_id}|${p.sku}`, p]));
    const conNombre = new Map(existentes.filter((p) => p.name && p.name !== p.sku).map((p) => [p.sku, p.name]));

    const altas: Record<string, unknown>[] = [];
    const cambios: Record<string, unknown>[] = [];
    for (const f of filas) {
      const h = hereda(f.sku);
      const nombre = conNombre.get(f.sku) || f.nombre.trim().slice(0, 300) || h?.nombre || f.sku;
      for (const inv of inventarios) {
        const p = enInv.get(`${inv}|${f.sku}`);
        if (p)
          cambios.push({
            id: p.id, inventory_id: inv, sku: p.sku, name: p.name && p.name !== p.sku ? p.name : nombre,
            brand: p.brand ?? m, cost_cents: f.costo, price_cents: f.precio,
          });
        else
          altas.push({
            inventory_id: inv, sku: f.sku, name: nombre, brand: m, cost_cents: f.costo, price_cents: f.precio, quantity: 0, is_active: true,
            familia: h?.familia ?? null, sistema: h?.sistema ?? null, descripcion: h?.descripcion ?? null,
          });
      }
    }
    if (cambios.length) {
      const { error } = await DB.from("products").upsert(cambios, { onConflict: "id" });
      if (error) throw new Error(error.message ?? "No se pudieron actualizar los precios");
    }
    let creadas: { id: string; sku: string }[] = [];
    if (altas.length) {
      const { data, error } = await DB.from("products").insert(altas).select("id, sku");
      if (error) throw new Error(error.message ?? "No se pudieron dar de alta");
      creadas = (data ?? []) as { id: string; sku: string }[];
    }

    // 3. Cars: the new rows, and existing ones that had none.
    const sinCarros = existentes.filter((p) => inventarios.includes(p.inventory_id) && !p.product_tags?.length);
    const tags = [...creadas, ...sinCarros].flatMap((p) => (hereda(p.sku)?.tags ?? []).map((t) => ({ product_id: p.id, ...t })));
    for (const parte of trozos(tags, 500)) {
      const { error } = await DB.from("product_tags").upsert(parte, { onConflict: "product_id,tag_id", ignoreDuplicates: true });
      if (error) throw new Error(error.message ?? "No se pudieron copiar los carros");
    }

    // 4. The rest of each group is now found by the new number too.
    if (grupoDe.size) await refrescar([...new Set(grupoDe.values())], []);
    updateTag("tienda");
    const nuevasSku = new Set(creadas.map((p) => p.sku));
    return { nuevas: nuevasSku.size, actualizadas: filas.filter((f) => !nuevasSku.has(f.sku)).length, ligadas: grupoDe.size };
  });
}

// The owner's setup per brand lives beside the list factors:
// config_negocio.factores_lista = { "grob": 0.93, "lista:ACP": {…} }.
export async function reglasListas(): Promise<Record<string, ReglaLista>> {
  await puede();
  const { data } = await DB.from("config_negocio").select("factores_lista").eq("id", 1).maybeSingle();
  const todo = (data as { factores_lista: Record<string, unknown> | null } | null)?.factores_lista ?? {};
  return Object.fromEntries(
    Object.entries(todo)
      .filter(([k, v]) => k.startsWith("lista:") && typeof v === "object" && v !== null)
      .map(([k, v]) => [k.slice(6), v as ReglaLista]),
  );
}

export async function guardarReglaLista(marca: string, regla: ReglaLista): Promise<ActionResult<null>> {
  return attempt("guardarReglaLista", async () => {
    await puede();
    const m = marcaLimpia(marca);
    if (!m || JSON.stringify(regla).length > 8000) throw new Error("No se pudo guardar la regla");
    const { data } = await DB.from("config_negocio").select("factores_lista").eq("id", 1).maybeSingle();
    const actual = (data as { factores_lista: Record<string, unknown> | null } | null)?.factores_lista ?? {};
    const { error } = await DB.from("config_negocio").update({ factores_lista: { ...actual, [`lista:${m}`]: regla } }).eq("id", 1);
    if (error) throw new Error(error.message ?? "No se pudo guardar la regla");
    return null;
  });
}
