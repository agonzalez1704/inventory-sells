import { MARCA } from "@/lib/marca";
import { createInsForgeServerClient } from "@/lib/insforge/server";
import { requirePagePermiso, getPermisos } from "@/lib/auth/profile";
import { getPrecioBasePos } from "@/modules/sales/pos-prefs";
import { SalesScreen, type SalesProduct } from "@/modules/sales/SalesScreen";
import { listarCategorias } from "@/modules/inventory/buscar";
import { fiadoExigeCliente, posClickAbreDetalle, comprobanteObligatorio, piezaFueraActiva } from "@/modules/config/negocio";
import { inventariosAjenos } from "@/modules/sucursales/guard";
import { inventariosSoloConsulta } from "@/modules/inventory/solo-consulta";
import { getTiendaInfo } from "@/modules/config/lib";
import { encabezadoTicket, terminosGarantia } from "@/lib/tienda-info";
import { hayVehiculos } from "@/modules/vehiculos/actions";
import { cargarReglas } from "@/modules/precios/actions";


// The register: search products, build the cart, cobrar. The sales history lives
// in its own tab (/ventas) so this screen stays focused on ringing up a sale.

export default async function PosPage() {
  const userId = await requirePagePermiso("pos_vender");
  const perms = await getPermisos(userId);
  const verCostos = perms.has("admin_total") || perms.has("costos_ver");
  const esAdmin = perms.has("admin_total");
  const puedeCotizar = esAdmin || perms.has("cotizar");
  // Credit over the limit: who releases it, and who has to ask (Ruli asks live).
  const puedeLiberar = esAdmin || perms.has("credito_autorizar");
  const pideAutorizacion = MARCA.id === "ruli" && !puedeLiberar;
  const insforge = await createInsForgeServerClient();

  // The first screenful, not the catalog. Shipping every active product was
  // fine at 614 and is ~3 MB per page load at 21k — before the till can ring
  // anything up. Searching happens in the database from here on.
  const [{ data: productData }, { data: invData }, { data: customerData }, categoriasData] =
    await Promise.all([
      insforge.database
        .from("products")
        .select(
          "id, inventory_id, sku, name, brand, size, category, price_cents, cost_cents, quantity, image_url",
        )
        .eq("is_active", true)
        .order("quantity", { ascending: false })
        .order("name", { ascending: true })
        .limit(30),
      insforge.database.from("inventories").select("id, name, sucursales(nombre)").order("created_at", { ascending: true }),
      // Ruli sells to one number inside the customer, so its till also loads
      // every number. (telefono_etiqueta only exists in Ruli's database.)
      MARCA.id === "ruli"
        ? insforge.database
            .from("customers")
            .select("id, numero, nombre, telefono, telefono_etiqueta, is_system, descuento_pct, tipo, direccion, referencias, customer_phones(telefono, etiqueta)")
            .eq("is_active", true)
            .order("is_system", { ascending: false })
            .order("nombre", { ascending: true })
        : insforge.database
            .from("customers")
            .select("id, numero, nombre, telefono, is_system, descuento_pct, tipo")
            .eq("is_active", true)
            .order("is_system", { ascending: false })
            .order("nombre", { ascending: true }),
      listarCategorias(),
    ]);

  const [precioBase, exigeCliente, clickDetalle, comprobanteOblig, tienda, conVehiculos, piezaFuera, reglas] = await Promise.all([
    getPrecioBasePos(),
    fiadoExigeCliente(),
    posClickAbreDetalle(),
    comprobanteObligatorio(),
    getTiendaInfo(),
    hayVehiculos(),
    piezaFueraActiva(),
    cargarReglas(),
  ]);

  type Inv = { id: string; name: string; sucursales: { nombre: string } | { nombre: string }[] | null };
  const invName = new Map(((invData ?? []) as unknown as Inv[]).map((i) => [i.id, i.name]));
  const invSucursal = new Map(
    ((invData ?? []) as unknown as Inv[]).map((i) => [i.id, (Array.isArray(i.sucursales) ? i.sucursales[0] : i.sucursales)?.nombre ?? null]),
  );
  // The cost is fetched but dropped before this reaches a browser that may not
  // see it. This first screenful renders before any search runs, so leaving it
  // in would hand the cost of thirty products to every seller who opens the
  // till, whether or not the card draws it. (The select stays one literal: the
  // SDK types it at compile time and cannot parse a ternary.)
  // Branch-linked stock elsewhere stays VISIBLE — "no tengo aquí, pero en
  // Panorama sí, se lo mando traer" is a sale — it just can't be added to the
  // cart; the server rejects it anyway if something slips through.
  const [ajenos, consulta] = await Promise.all([
    inventariosAjenos(userId).then((m) => Object.fromEntries(m)),
    inventariosSoloConsulta().then((m) => Object.fromEntries(m)),
  ]);
  const products = (
    (productData ?? []) as (SalesProduct & { inventory_id: string })[]
  ).map((p) => ({
    ...p,
    cost_cents: verCostos ? p.cost_cents : undefined,
    inventory_name: invName.get(p.inventory_id) ?? null,
    sucursal_name: invSucursal.get(p.inventory_id) ?? null,
  }));

  const customers = ((customerData ?? []) as unknown as {
    id: string;
    nombre: string;
    telefono: string;
    telefono_etiqueta?: string | null;
    is_system: boolean;
    descuento_pct: number | null;
    tipo: string | null;
    customer_phones?: { telefono: string; etiqueta: string | null }[];
    direccion?: string | null;
    referencias?: string | null;
  }[]).map(({ customer_phones, telefono_etiqueta, direccion, referencias, ...c }) => ({
    ...c,
    direccion: [direccion, referencias].filter((x) => x?.trim()).join(" · ") || null,
    // Principal first; absent on Fiable, where the picker stays as it was.
    telefonos:
      customer_phones && !c.is_system
        ? [{ telefono: c.telefono, nombre: telefono_etiqueta ?? null }, ...customer_phones.map((p) => ({ telefono: p.telefono, nombre: p.etiqueta }))]
        : undefined,
  }));

  // Counts travel with them: they decide which get a chip and which sit in
  // the searchable list.
  const categorias = categoriasData;

  return (
    <SalesScreen
      products={products}
      categorias={categorias}
      customers={customers}
      verCostos={verCostos}
      precioBase={precioBase}
      fiadoExigeCliente={exigeCliente}
      clickAbreDetalle={clickDetalle}
      comprobanteObligatorio={comprobanteOblig}
      piezaFuera={piezaFuera}
      inventariosAjenos={ajenos}
      inventariosConsulta={consulta}
      esAdmin={esAdmin}
      puedeLiberar={puedeLiberar}
      pideAutorizacion={pideAutorizacion}
      pideEntrega={MARCA.id === "ruli"}
      apartar={MARCA.id !== "ruli"}
      compraFuera={MARCA.id === "ruli"}
      precioVendedor={MARCA.id === "ruli"}
      puedeCotizar={puedeCotizar}
      garantia={terminosGarantia(tienda)}
      encabezado={encabezadoTicket(tienda)}
      porVehiculo={conVehiculos}
      reglas={reglas}
      inventarios={Object.fromEntries(
        [...invName].map(([id, name], orden) => [id, { name, sucursal: invSucursal.get(id) ?? null, orden }]),
      )}
    />
  );
}
