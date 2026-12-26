import "server-only";
import { insforgeAdmin } from "@/lib/insforge/admin";
import { enviarPlantilla, enviarTexto } from "@/lib/kapso";
import { MARCA } from "@/lib/marca";
import { pushToUsers } from "@/lib/push";
import { resolverRemitente } from "@/modules/agent/identidad";
import { guardarMensaje } from "@/modules/agent/memoria";
import { marcarAsesor } from "@/modules/agent/handoff";
import { diezDigitos, parametrosPedido, textoPedido } from "./pedido-texto";

// Ruli only: the columns behind this file exist only in Ruli's database.

const DB = insforgeAdmin.database;

export type PedidoProveedor = {
  compraId: string;
  proveedor: string;
  almacen: string | null;
  piezas: { qty: number; nombre: string }[];
  /** The same words the WhatsApp carries, to copy by hand. */
  texto: string;
  enviado: boolean;
  error: string | null;
};

type Fila = {
  id: string;
  created_by: string;
  folio_pedido: string | null;
  wa_estado: string | null;
  wa_error: string | null;
  estado: string;
  proveedores: { nombre: string; contacto: string | null; telefono: string | null } | null;
  inventories: { name: string } | null;
  compra_items: { qty: number; products: { name: string; sku: string | null; brand: string | null } | null }[];
};

const COLS =
  "id, created_by, folio_pedido, wa_estado, wa_error, estado, proveedores(nombre, contacto, telefono), inventories(name), compra_items(qty, products(name, sku, brand))";

function partes(c: Fila) {
  return {
    quien: (c.proveedores?.contacto || c.proveedores?.nombre || "").trim(),
    almacen: c.inventories?.name ?? null,
    folio: c.folio_pedido ?? c.id.slice(0, 8).toUpperCase(),
    piezas: c.compra_items.map((i) => ({
      qty: Number(i.qty),
      sku: i.products?.sku ?? null,
      nombre: i.products?.name ?? "Pieza",
      marca: i.products?.brand ?? null,
    })),
  };
}

/** Meta delivers free text only within 24 h of their last message, and says
 *  "accepted" either way — so we look before claiming it was sent. */
async function escribioHoy(diez: string): Promise<boolean> {
  const { data } = await DB.from("wa_mensajes")
    .select("id")
    .like("numero", `%${diez}`)
    .eq("rol", "user")
    .gte("created_at", new Date(Date.now() - 24 * 3_600_000).toISOString())
    .limit(1);
  return (data ?? []).length > 0;
}

async function mandar(c: Fila): Promise<string | null> {
  const phone = process.env.KAPSO_PHONE_NUMBER_ID;
  const diez = diezDigitos(c.proveedores?.telefono);
  if (!diez) return "El proveedor no tiene WhatsApp registrado";
  if (!phone) return "El WhatsApp de la refaccionaria no está conectado";
  const { quien, folio, piezas, almacen } = partes(c);
  const para = `52${diez}`;
  const texto = textoPedido(quien, MARCA.tienda.nombre, piezas, folio, almacen);

  const plantilla = process.env.WA_PLANTILLA_PEDIDO_PROVEEDOR;
  if (await escribioHoy(diez)) await enviarTexto(phone, para, texto);
  else if (plantilla) {
    const params = parametrosPedido(quien, piezas, folio, almacen);
    if (!params) return "El pedido es muy largo para mandarlo solo: cópialo y mándalo";
    await enviarPlantilla(phone, para, plantilla, params);
  } else {
    console.error("enviarPedidos: falta WA_PLANTILLA_PEDIDO_PROVEEDOR");
    return "Falta conectar la plantilla de WhatsApp para pedidos: cópialo y mándalo";
  }

  // In the bandeja like anything we wrote, so their answer has its question.
  const r = await resolverRemitente([{ conversation: { phone_number: para } }]);
  if (r) {
    await guardarMensaje(r.clave, "asesor", texto);
    await DB.from("compras").update({ wa_clave: r.clave }).eq("id", c.id);
  }
  return null;
}

/** Send what hasn't gone out, and say how every order ended. */
export async function enviarPedidos(
  filtro: { saleId: string } | { compraId: string },
  /** Only this seller's purchases (null: someone who manages purchases). */
  deQuien: string | null,
): Promise<PedidoProveedor[]> {
  let q = DB.from("compras").select(COLS).eq("estado", "recibida");
  q = "saleId" in filtro ? q.eq("sale_id", filtro.saleId) : q.eq("id", filtro.compraId).not("sale_id", "is", null);
  if (deQuien) q = q.eq("created_by", deQuien);
  const { data, error } = await q.order("created_at", { ascending: true });
  if (error) throw new Error(error.message ?? "No se pudieron leer los pedidos");

  return Promise.all(
    ((data ?? []) as unknown as Fila[]).map(async (c) => {
      let enviado = c.wa_estado === "enviado";
      let fallo = c.wa_error;
      if (!enviado) {
        // Whoever claims the row sends it: two taps are one WhatsApp. A claim
        // older than two minutes died halfway and can be taken again.
        const viejo = new Date(Date.now() - 120_000).toISOString();
        const { data: mio } = await DB.from("compras")
          .update({ wa_estado: "enviando", wa_at: new Date().toISOString() })
          .eq("id", c.id)
          .or(`wa_estado.is.null,wa_estado.eq.error,and(wa_estado.eq.enviando,wa_at.lt.${viejo})`)
          .select("id");
        if ((mio ?? []).length) {
          try {
            fallo = await mandar(c);
          } catch (e) {
            console.error("enviarPedidos:", e);
            fallo = "WhatsApp no aceptó el mensaje";
          }
          enviado = !fallo;
          await DB.from("compras")
            .update({ wa_estado: enviado ? "enviado" : "error", wa_error: fallo, wa_at: new Date().toISOString() })
            .eq("id", c.id);
        } else fallo = "Se está enviando";
      }
      const { quien, folio, piezas, almacen } = partes(c);
      return {
        compraId: c.id,
        proveedor: c.proveedores?.nombre ?? "Proveedor",
        almacen,
        piezas: piezas.map(({ qty, nombre }) => ({ qty, nombre })),
        texto: textoPedido(quien, MARCA.tienda.nombre, piezas, folio, almacen),
        enviado,
        error: enviado ? null : fallo,
      };
    }),
  );
}

/**
 * A supplier answering an order: kept in the bandeja for a person, never for
 * the sales agent. Only for a week after an order, so a supplier who also buys
 * from us is a customer again the rest of the time. Returns their recent
 * orders, newest first; null when this isn't a supplier answering.
 */
export async function proveedorContesta(telefono: string, clave: string, texto: string): Promise<string[] | null> {
  if (MARCA.id !== "ruli") return null;
  const diez = diezDigitos(telefono);
  if (!diez) return null;
  const { data } = await DB.from("compras")
    .select("id, created_by, folio_pedido, respondio_at, proveedores(nombre, telefono)")
    .eq("wa_estado", "enviado")
    .gte("wa_at", new Date(Date.now() - 7 * 86_400_000).toISOString())
    .order("wa_at", { ascending: false })
    .limit(200);
  const suyas = (
    (data ?? []) as unknown as {
      id: string;
      created_by: string;
      folio_pedido: string | null;
      respondio_at: string | null;
      proveedores: { nombre: string; telefono: string | null } | null;
    }[]
  ).filter((c) => diezDigitos(c.proveedores?.telefono) === diez);
  if (!suyas.length) return null;

  const nombre = suyas[0].proveedores?.nombre ?? "El proveedor";
  await guardarMensaje(clave, "user", texto);
  await marcarAsesor(clave, `Proveedor: ${nombre}`, texto);
  // ponytail: an answer counts for every open order of that supplier; tell them
  // apart by the folio they quote if several a day ever becomes normal.
  const abiertas = suyas.filter((c) => !c.respondio_at);
  if (abiertas.length)
    await DB.from("compras")
      .update({ respondio_at: new Date().toISOString(), wa_clave: clave })
      .in("id", abiertas.map((c) => c.id));
  await pushToUsers([...new Set((abiertas.length ? abiertas : suyas.slice(0, 1)).map((c) => c.created_by))], {
    title: `${nombre} contestó el pedido`,
    body: texto.slice(0, 140),
    url: `/asesor?chat=${encodeURIComponent(clave)}`,
    tag: `proveedor-${clave}`,
  });
  return suyas.map((c) => c.id);
}
