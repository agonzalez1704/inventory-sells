import type { MetadataRoute } from "next";
import { unstable_cache } from "next/cache";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { MARCA } from "@/lib/marca";
import { urlCanonica } from "@/lib/url";

// Products are listed here so crawlers can reach them by their own path rather
// than by walking /tienda's filter combinations, which robots.ts blocks. That
// trade is the reason this file exists: without it, blocking the query strings
// would hide most of the catalogue.
//
// Built per request rather than prerendered, and the catalogue read behind it
// cached for a day. Prerendering looks better on paper — a static file — but it
// makes every deploy depend on the database answering during the build, and a
// database that has just been paused for quota is exactly when you need to be
// able to deploy. The cache means the read still happens once a day, not once
const UN_DIA = 86400;

// The protocol's ceiling is 50,000 URLs per file. Ruli has 20k parts priced and
// in stock and this stays one file until that changes.
const TOPE = 49_000;
const PAGINA = 1000; // the database hands over 1000 rows at most, silently

// The InsForge client marks its requests no-store, so plain fetch caching does
// not apply and every crawler fetch would re-read every product id — exactly
// what the sitemap exists to prevent. unstable_cache caches the result
// regardless of what the underlying request asked for.
const listar = unstable_cache(
  async () => {
    // Only what a customer can buy today: active, priced and in stock. One page
    // per SKU, the oldest row, since each warehouse has its own copy of a part.
    // Only ids are kept: the cache refuses entries over 2 MB.
    const porSku = new Map<string, string>();
    for (let desde = 0; porSku.size < TOPE; desde += PAGINA) {
      const { data, error } = await insforgeAdmin.database
        .from("products")
        .select("id, sku, inventories(solo_consulta)")
        .eq("is_active", true)
        .gt("price_cents", 0)
        .gt("quantity", 0)
        .order("created_at")
        .order("id")
        .range(desde, desde + PAGINA - 1);
      // Loud on purpose. Swallowing this publishes a sitemap saying the shop has
      // one page, which is worse than not publishing one — and it looks fine.
      if (error) throw new Error(`sitemap: ${error.message ?? "no pude leer el catálogo"}`);
      const filas = (data ?? []) as unknown as { id: string; sku: string; inventories: { solo_consulta: boolean | null } | null }[];
      for (const p of filas)
        // A supplier's solo-consulta row (Grob) has no page.
        if (!p.inventories?.solo_consulta && !porSku.has(p.sku)) porSku.set(p.sku, p.id);
      if (filas.length < PAGINA) break;
    }
    return [...porSku.values()];
  },
  ["sitemap-productos-2"],
  { revalidate: UN_DIA },
);

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = urlCanonica();
  const productos = await listar();

  return [
    ...(MARCA.id === "ruli" ? [{ url: `${base}/` }] : []),
    { url: `${base}/tienda` },
    // Bare on purpose: Google ignores priority and changefreq, and 20k entries
    // must stay under Vercel's 4.5 MB response limit.
    ...productos.map((id) => ({ url: `${base}/tienda/${id}` })),
  ];
}
