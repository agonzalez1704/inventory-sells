"use server";

import { claveSku } from "@/lib/sku";
import { slugify } from "@/lib/slug";

import { insforgeAdmin } from "@/lib/insforge/admin";
import { createInsForgeServerClient } from "@/lib/insforge/server";
import { assertPermiso, permisosDe } from "@/lib/auth/profile";
import { toCents } from "@/lib/money";
import { attempt, type ActionResult } from "@/lib/errors";
import { updateTag } from "next/cache";
import { MARCA } from "@/lib/marca";
import { enviarPedidos } from "./pedido";
import { yaRecogida, type SalidaVenta } from "./estado";

export type CompraEstado = "borrador" | "recibida" | "cancelada";
export type Condicion = "contado" | "credito";

export type CompraItem = {
  id: string;
  product_id: string;
  qty: number;
  costo_unitario_cents: number;
  line_total_cents: number;
  /** How much of this line has been covered by itemized payments. */
  pagado_cents?: number;
  /** Ruli: what the supplier's ticket charged for one, IVA included. */
  costo_proveedor_cents?: number | null;
  products?: { sku: string; name: string; price_cents?: number } | null;
};

export type Compra = {
  id: string;
  proveedor_id: string;
  folio_factura: string | null;
  fecha_ingreso: string;
  condicion: Condicion;
  dias_credito: number;
  vence_el: string;
  pronto_pago: boolean;
  pronto_pago_pct: number | null;
  pronto_pago_dias: number | null;
  total_factura_cents: number;
  estado: CompraEstado;
  notas: string | null;
  created_at: string;
  proveedores?: { nombre: string } | null;
  compra_items?: CompraItem[];
  /** What the supplier quotes back ("C-0012"); only purchases born from a sale. */
  folio_pedido?: string | null;
  sale_id?: string | null;
  /** Ruli: when the supplier's ticket arrived. */
  ticket_at?: string | null;
  /** Ruli: how this purchase came out of a sale. */
  venta?: {
    almacen: string | null;
    vendedor: string | null;
    cliente: string | null;
    anulada: boolean;
    saldo_cents: number;
    enviado: boolean;
    contesto: boolean;
    chat: string | null;
    /** The pieces were already fetched from the supplier. */
    recogida: boolean;
  } | null;
};

const COLS =
  "id, proveedor_id, folio_factura, fecha_ingreso, condicion, dias_credito, vence_el, " +
  "pronto_pago, pronto_pago_pct, pronto_pago_dias, total_factura_cents, estado, notas, created_at";

export async function listarCompras(): Promise<Compra[]> {
  await assertPermiso("abastecer");
  if (MARCA.id === "ruli") return listarComprasRuli();
  const { data } = await insforgeAdmin.database
    .from("compras")
    .select(`${COLS}, proveedores(nombre), compra_items(qty, line_total_cents)`)
    .order("fecha_ingreso", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  return (data ?? []) as unknown as Compra[];
}

const COLS_RULI =
  "folio_pedido, sale_id, ticket_at, wa_estado, wa_clave, respondio_at, recogida_at, created_by, inventories(name), " +
  "sales(status, customer_name, surtida_at, en_camino_at, entregada_at)";

// Same list, plus where each one came from. Apart because these columns exist
// only in Ruli's database.
async function listarComprasRuli(): Promise<Compra[]> {
  const { data, error } = await insforgeAdmin.database
    .from("compras")
    .select(
      `${COLS}, ${COLS_RULI}, proveedores(nombre), ` +
        "compra_items(id, product_id, qty, costo_unitario_cents, costo_proveedor_cents, line_total_cents, products(sku, name))",
    )
    .order("fecha_ingreso", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message ?? "No se pudieron leer las compras");
  return conVenta(data ?? []);
}

async function conVenta(data: unknown[]): Promise<Compra[]> {
  const filas = data as (Compra & {
    wa_estado: string | null;
    wa_clave: string | null;
    respondio_at: string | null;
    recogida_at: string | null;
    created_by: string;
    inventories: { name: string } | null;
    sales: ({ status: string; customer_name: string | null } & SalidaVenta) | null;
  })[];
  const deVenta = filas.filter((c) => c.sale_id);
  if (!deVenta.length) return filas;
  const [{ data: saldos }, { data: perfiles }] = await Promise.all([
    insforgeAdmin.database.from("compras_saldo").select("compra_id, saldo_cents").in("compra_id", deVenta.map((c) => c.id)),
    insforgeAdmin.database.from("profiles").select("id, full_name").in("id", [...new Set(deVenta.map((c) => c.created_by))]),
  ]);
  const saldo = new Map(((saldos ?? []) as { compra_id: string; saldo_cents: number }[]).map((s) => [s.compra_id, Number(s.saldo_cents)]));
  const nombre = new Map(((perfiles ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name]));
  return filas.map((c) => ({
    ...c,
    venta: c.sale_id
      ? {
          almacen: c.inventories?.name ?? null,
          vendedor: nombre.get(c.created_by) ?? null,
          cliente: c.sales?.customer_name ?? null,
          anulada: c.sales?.status === "void",
          saldo_cents: saldo.get(c.id) ?? 0,
          enviado: c.wa_estado === "enviado",
          contesto: !!c.respondio_at,
          chat: c.wa_clave,
          recogida: yaRecogida(c.recogida_at, c.sales),
        }
      : null,
  }));
}

/** "Enviar pedido" from Compras: the WhatsApp that didn't go out at the till. */
export async function mandarPedidoDeCompra(compraId: string): Promise<ActionResult> {
  return attempt("mandarPedidoDeCompra", async () => {
    await assertPermiso("abastecer");
    const [r] = await enviarPedidos({ compraId }, null);
    if (!r) throw new Error("Esa compra no tiene pedido que enviar");
    if (!r.enviado) throw new Error(`No se envió. ${r.error ?? ""}`.trim());
    return null;
  });
}

/** "Ya se recogió" on a purchase born from a sale, and its undo. */
export async function marcarRecogida(compraId: string, recogida: boolean): Promise<ActionResult> {
  return attempt("marcarRecogida", async () => {
    const userId = await assertPermiso("abastecer");
    const { data, error } = await insforgeAdmin.database
      .from("compras")
      .update({ recogida_at: recogida ? new Date().toISOString() : null, recogida_por: recogida ? userId : null })
      .eq("id", compraId)
      .eq("estado", "recibida")
      .not("sale_id", "is", null)
      .select("id");
    if (error) throw new Error(error.message ?? "No se guardó");
    if (!data?.length) throw new Error("Esa compra ya no está por recoger");
    return null;
  });
}

/** "Falta costo": what the almacén's row did not know when the piece was sold. */
export async function ponerCostoCompra(costos: { itemId: string; pesos: number }[]): Promise<ActionResult> {
  return attempt("ponerCostoCompra", async () => {
    await assertPermiso("abastecer");
    const insforge = await createInsForgeServerClient();
    for (const c of costos) {
      const { error } = await insforge.database.rpc("compra_poner_costo", { p_item_id: c.itemId, p_costo_cents: toCents(c.pesos) });
      if (error) throw new Error(error.message ?? "No se guardó el costo");
    }
    return null;
  });
}

export async function getCompra(id: string): Promise<Compra | null> {
  await assertPermiso("abastecer");
  const { data } = await insforgeAdmin.database
    .from("compras")
    .select(
      `${COLS}, ${MARCA.id === "ruli" ? `${COLS_RULI}, ` : ""}proveedores(nombre), ` +
        `compra_items(id, product_id, qty, costo_unitario_cents, ${MARCA.id === "ruli" ? "costo_proveedor_cents, " : ""}line_total_cents, pagado_cents, products(sku, name, price_cents))`,
    )
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  return MARCA.id === "ruli" ? (await conVenta([data]))[0] : (data as unknown as Compra);
}

export type CompraInput = {
  proveedor_id: string;
  folio_factura: string | null;
  fecha_ingreso: string; // yyyy-mm-dd
  condicion: Condicion;
  dias_credito: number;
  pronto_pago: boolean;
  pronto_pago_pct: number | null;
  pronto_pago_dias: number | null;
  total_factura: number; // pesos, lo que dice el papel
  notas: string | null;
};

function clean(input: CompraInput) {
  if (!input.proveedor_id) throw new Error("Elige el proveedor");
  const dias = Math.max(0, Math.round(Number(input.dias_credito) || 0));
  if (dias > 365) throw new Error("Días de crédito fuera de rango");
  const pct = input.pronto_pago ? Number(input.pronto_pago_pct) : null;
  if (input.pronto_pago && (!Number.isFinite(pct!) || pct! <= 0 || pct! > 100))
    throw new Error("Descuento de pronto pago inválido (1 a 100)");
  return {
    proveedor_id: input.proveedor_id,
    folio_factura: input.folio_factura?.trim() || null,
    fecha_ingreso: input.fecha_ingreso,
    condicion: input.condicion,
    dias_credito: input.condicion === "credito" ? dias : 0,
    pronto_pago: input.pronto_pago,
    pronto_pago_pct: input.pronto_pago ? pct : null,
    pronto_pago_dias: input.pronto_pago
      ? Math.max(1, Math.round(Number(input.pronto_pago_dias) || 1))
      : null,
    total_factura_cents: Math.max(0, toCents(input.total_factura || 0)),
    notas: input.notas?.trim() || null,
  };
}

export async function crearCompra(input: CompraInput): Promise<ActionResult<{ id: string }>> {
  return attempt("crearCompra", async () => {
    const userId = await assertPermiso("abastecer");
    const { data, error } = await insforgeAdmin.database
      .from("compras")
      .insert([{ ...clean(input), created_by: userId }])
      .select("id")
      .single();
    if (error || !data) {
      if (/duplicate|unique/i.test(error?.message ?? ""))
        throw new Error("Ya registraste esa factura para este proveedor");
      throw new Error(error?.message ?? "Error al crear la compra");
    }
    return { id: (data as { id: string }).id };
  });
}

async function assertBorrador(compraId: string) {
  const { data } = await insforgeAdmin.database
    .from("compras")
    .select("estado")
    .eq("id", compraId)
    .maybeSingle();
  const estado = (data as { estado: CompraEstado } | null)?.estado;
  if (!estado) throw new Error("Compra no encontrada");
  if (estado !== "borrador")
    throw new Error(`La compra ya fue ${estado}; solo un borrador se puede editar`);
}

export async function editarCompra(id: string, input: CompraInput): Promise<void> {
  await assertPermiso("abastecer");
  await assertBorrador(id);
  const { error } = await insforgeAdmin.database
    .from("compras")
    .update(clean(input))
    .eq("id", id);
  if (error) {
    if (/duplicate|unique/i.test(error.message ?? ""))
      throw new Error("Ya registraste esa factura para este proveedor");
    throw new Error(error.message ?? "Error al guardar");
  }
}

// qty is the TOTAL wanted for that product — one line per product per invoice.
export async function ponerItem(
  compraId: string,
  productId: string,
  qty: number,
  costoPesos: number,
  /** Sale price captured alongside the purchase. Null/undefined = don't touch. */
  precioVentaPesos?: number | null,
): Promise<void> {
  await assertPermiso("abastecer");
  await assertBorrador(compraId);
  if (!Number.isInteger(qty) || qty <= 0) throw new Error("Cantidad inválida");
  const costo = Math.max(0, toCents(costoPesos || 0));

  await insforgeAdmin.database
    .from("compra_items")
    .delete()
    .eq("compra_id", compraId)
    .eq("product_id", productId);
  const { error } = await insforgeAdmin.database
    .from("compra_items")
    .insert([{ compra_id: compraId, product_id: productId, qty, costo_unitario_cents: costo }]);
  if (error) throw new Error(error.message ?? "Error al agregar el producto");
  await ponerPrecioVenta(productId, precioVentaPesos);
}

/**
 * The sale price, set at the moment of purchase capture — because that is the
 * moment somebody is already thinking about this product's numbers, and
 * skipping it here is exactly how the catalog fills with products nobody ever
 * priced. Answers to the same permiso as every other price change; the form
 * hides the field from whoever lacks it, this is the backstop.
 */
async function ponerPrecioVenta(
  productId: string,
  precioVentaPesos: number | null | undefined,
): Promise<void> {
  if (precioVentaPesos == null) return;
  const perms = await permisosDe();
  if (!perms.has("admin_total") && !perms.has("precios_gestionar"))
    throw new Error("Sin permiso para cambiar precios");
  const precio = Math.max(0, toCents(precioVentaPesos));
  const { error } = await insforgeAdmin.database
    .from("products")
    .update({ price_cents: precio })
    .eq("id", productId);
  if (error) throw new Error(error.message ?? "No se pudo guardar el precio");
  updateTag("tienda");
}

export async function quitarItem(compraId: string, itemId: string): Promise<void> {
  await assertPermiso("abastecer");
  await assertBorrador(compraId);
  const { error } = await insforgeAdmin.database
    .from("compra_items")
    .delete()
    .eq("id", itemId)
    .eq("compra_id", compraId);
  if (error) throw new Error(error.message ?? "Error al quitar el producto");
}

// Receiving moves stock, so it goes through the RPC on the USER-scoped client:
// the ledger records who received the goods.
export async function recibirCompra(id: string): Promise<{ piezas: number; total_cents: number }> {
  await assertPermiso("abastecer");
  const insforge = await createInsForgeServerClient();
  const { data, error } = await insforge.database.rpc("confirmar_compra", { p_id: id });
  if (error) throw new Error(error.message ?? "No se pudo recibir la compra");
  const row = (Array.isArray(data) ? data[0] : data) as
    | { piezas: number; total_cents: number }
    | undefined;
  return { piezas: Number(row?.piezas ?? 0), total_cents: Number(row?.total_cents ?? 0) };
}

export async function cancelarCompra(id: string): Promise<void> {
  await assertPermiso("abastecer");
  const insforge = await createInsForgeServerClient();
  const { error } = await insforge.database.rpc("cancelar_compra", { p_id: id });
  if (error) {
    // The products CHECK is what refuses to invent negative stock.
    if (/quantity_check|violates/i.test(error.message ?? ""))
      throw new Error(
        "No se puede cancelar: parte de esa mercancía ya salió del inventario. Ajusta el stock primero.",
      );
    throw new Error(error.message ?? "No se pudo cancelar la compra");
  }
}

// ---- Parte 2: notas de crédito, pagos y saldo ----

export type NotaTipo = "no_llego" | "devolucion" | "descuento";
export type MetodoPago = "transferencia" | "cheque" | "efectivo";

export type NotaCredito = {
  id: string;
  tipo: NotaTipo;
  monto_cents: number;
  motivo: string | null;
  fecha: string;
  compra_nota_items?: {
    id: string;
    qty: number;
    costo_unitario_cents: number;
    line_total_cents: number;
    products?: { sku: string; name: string } | null;
  }[];
};

export type Pago = {
  id: string;
  monto_cents: number;
  metodo: MetodoPago;
  fecha: string;
  referencia: string | null;
  notas: string | null;
  /** Signed URL of the transfer screenshot, when one was attached. */
  imagen_url?: string | null;
  /** Which line items this payment covered: [{item_id, monto_cents, nombre}]. */
  detalle?: { item_id: string; monto_cents: number; nombre?: string }[] | null;
};

export type Saldo = {
  base_cents: number;
  notas_cents: number;
  pagado_cents: number;
  saldo_cents: number;
};

export async function getSaldo(compraId: string): Promise<Saldo> {
  await assertPermiso("abastecer");
  const { data } = await insforgeAdmin.database
    .from("compras_saldo")
    .select("base_cents, notas_cents, pagado_cents, saldo_cents")
    .eq("compra_id", compraId)
    .maybeSingle();
  const s = data as Saldo | null;
  return {
    base_cents: Number(s?.base_cents ?? 0),
    notas_cents: Number(s?.notas_cents ?? 0),
    pagado_cents: Number(s?.pagado_cents ?? 0),
    saldo_cents: Number(s?.saldo_cents ?? 0),
  };
}

export async function listarNotas(compraId: string): Promise<NotaCredito[]> {
  await assertPermiso("abastecer");
  const { data } = await insforgeAdmin.database
    .from("compra_notas_credito")
    .select(
      "id, tipo, monto_cents, motivo, fecha, " +
        "compra_nota_items(id, qty, costo_unitario_cents, line_total_cents, products(sku, name))",
    )
    .eq("compra_id", compraId)
    .order("fecha", { ascending: false });
  return (data ?? []) as unknown as NotaCredito[];
}

export async function listarPagos(compraId: string): Promise<Pago[]> {
  await assertPermiso("abastecer");
  const { data } = await insforgeAdmin.database
    .from("compra_pagos")
    .select("id, monto_cents, metodo, fecha, referencia, notas, imagen_key, detalle")
    .eq("compra_id", compraId)
    .order("fecha", { ascending: false });
  const rows = (data ?? []) as unknown as (Pago & { imagen_key: string | null })[];
  return Promise.all(
    rows.map(async (r) => ({
      ...r,
      imagen_url: r.imagen_key
        ? (await insforgeAdmin.storage.from("comprobantes").createSignedUrl(r.imagen_key, 3600))
            .data?.signedUrl ?? null
        : null,
    })),
  );
}

// A note that names products also returns that stock — the RPC does both in one
// transaction, on the user-scoped client so the ledger records who did it.
export async function registrarNota(input: {
  compraId: string;
  tipo: NotaTipo;
  motivo: string | null;
  items: { product_id: string; qty: number; costo_unitario_cents: number }[];
  montoPesos: number | null;
}): Promise<void> {
  await assertPermiso("abastecer");
  const conItems = input.items.length > 0;
  if (!conItems && !(input.montoPesos && input.montoPesos > 0))
    throw new Error("Indica el importe de la nota");

  const insforge = await createInsForgeServerClient();
  const { error } = await insforge.database.rpc("crear_nota_credito", {
    p_compra_id: input.compraId,
    p_tipo: input.tipo,
    p_motivo: input.motivo,
    p_items: conItems ? input.items : null,
    p_monto_cents: conItems ? null : Math.max(0, toCents(input.montoPesos || 0)),
  });
  if (error) {
    if (/quantity_check|violates/i.test(error.message ?? ""))
      throw new Error(
        "No se puede: esa mercancía ya salió del inventario. Ajusta el stock antes de registrar la nota.",
      );
    throw new Error(error.message ?? "No se pudo registrar la nota de crédito");
  }
}

export async function registrarPago(
  input: {
    compraId: string;
    montoPesos: number;
    metodo: MetodoPago;
    fecha: string;
    referencia: string | null;
    notas: string | null;
    /** Which line items this money covers. When present, amounts must sum to
     *  the payment — a partial invoice must say exactly what it paid. */
    partidas?: { itemId: string; montoPesos: number }[];
  },
  /** Optional "file": the transfer screenshot. */
  form?: FormData,
): Promise<void> {
  const userId = await assertPermiso("abastecer");
  const cents = Math.max(0, toCents(input.montoPesos || 0));
  if (cents <= 0) throw new Error("El pago debe ser mayor a cero");

  const partidas = (input.partidas ?? [])
    .map((pt) => ({ item_id: pt.itemId, monto_cents: Math.max(0, toCents(pt.montoPesos || 0)) }))
    .filter((pt) => pt.monto_cents > 0);
  if (partidas.length > 0) {
    const suma = partidas.reduce((a, pt) => a + pt.monto_cents, 0);
    if (suma !== cents)
      throw new Error(
        `Las partidas suman ${(suma / 100).toFixed(2)} y el pago es ${(cents / 100).toFixed(2)} — deben coincidir`,
      );
  }

  let imagenKey: string | null = null;
  const file = form?.get("file");
  if (file instanceof File && file.size > 0) {
    if (file.size > 8 * 1024 * 1024) throw new Error("La imagen pesa más de 8 MB");
    const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[file.type];
    if (!ext) throw new Error("Formato no válido (usa JPG, PNG o WebP)");
    const key = `compra-${input.compraId}/${crypto.randomUUID()}.${ext}`;
    const { data: up, error: errUp } = await insforgeAdmin.storage
      .from("comprobantes")
      .upload(key, file);
    if (errUp || !up) throw new Error(errUp?.message ?? "No se pudo subir la captura");
    imagenKey = up.key;
  }

  const { error } = await insforgeAdmin.database.from("compra_pagos").insert([
    {
      compra_id: input.compraId,
      monto_cents: cents,
      metodo: input.metodo,
      fecha: input.fecha,
      referencia: input.referencia?.trim() || null,
      notas: input.notas?.trim() || null,
      imagen_key: imagenKey,
      detalle: partidas.length > 0 ? partidas : null,
      created_by: userId,
    },
  ]);
  if (error) throw new Error(error.message ?? "No se pudo registrar el pago");

  // Mark each covered line. Read-then-write: a couple of rows, no contention.
  for (const pt of partidas) {
    const { data: it } = await insforgeAdmin.database
      .from("compra_items")
      .select("pagado_cents")
      .eq("id", pt.item_id)
      .maybeSingle();
    await insforgeAdmin.database
      .from("compra_items")
      .update({ pagado_cents: ((it as { pagado_cents: number } | null)?.pagado_cents ?? 0) + pt.monto_cents })
      .eq("id", pt.item_id);
  }
}

export async function borrarPago(id: string): Promise<void> {
  await assertPermiso("abastecer");
  // Un-mark the lines this payment had covered before dropping it.
  const { data } = await insforgeAdmin.database
    .from("compra_pagos")
    .select("detalle")
    .eq("id", id)
    .maybeSingle();
  const detalle = ((data as { detalle: { item_id: string; monto_cents: number }[] | null } | null)
    ?.detalle) ?? [];
  for (const pt of detalle) {
    const { data: it } = await insforgeAdmin.database
      .from("compra_items")
      .select("pagado_cents")
      .eq("id", pt.item_id)
      .maybeSingle();
    const actual = (it as { pagado_cents: number } | null)?.pagado_cents ?? 0;
    await insforgeAdmin.database
      .from("compra_items")
      .update({ pagado_cents: Math.max(0, actual - pt.monto_cents) })
      .eq("id", pt.item_id);
  }
  const { error } = await insforgeAdmin.database.from("compra_pagos").delete().eq("id", id);
  if (error) throw new Error(error.message ?? "No se pudo borrar el pago");
}

// What we owe each supplier: only received purchases with something left.
export type CuentaPorPagar = {
  proveedor_id: string;
  nombre: string;
  /** Net: positive = we owe, negative = they owe us. */
  saldo_cents: number;
  /** Of the above, how much is credit in our favour. */
  favor_cents: number;
  facturas: number;
  vencidas: number;
};

export async function cuentasPorPagar(): Promise<CuentaPorPagar[]> {
  await assertPermiso("abastecer");
  const [{ data: saldos }, { data: compras }, { data: provs }] = await Promise.all([
    insforgeAdmin.database
      .from("compras_saldo")
      .select("compra_id, proveedor_id, estado, saldo_cents"),
    insforgeAdmin.database.from("compras").select("id, vence_el, condicion"),
    insforgeAdmin.database.from("proveedores").select("id, nombre"),
  ]);

  const nombre = new Map(
    ((provs ?? []) as { id: string; nombre: string }[]).map((p) => [p.id, p.nombre]),
  );
  const vence = new Map(
    ((compras ?? []) as { id: string; vence_el: string; condicion: string }[]).map((c) => [
      c.id,
      c,
    ]),
  );
  const hoy = new Date().toISOString().slice(0, 10);

  const out = new Map<string, CuentaPorPagar>();
  for (const s of (saldos ?? []) as {
    compra_id: string;
    proveedor_id: string;
    estado: string;
    saldo_cents: number;
  }[]) {
    const saldo = Number(s.saldo_cents ?? 0);
    if (s.estado !== "recibida" || saldo === 0) continue;
    // A negative balance is money the supplier owes US — an invoice paid in full
    // for goods that never arrived, once the shortfall is a credit note. It used
    // to be dropped here along with the settled ones, so a credit you were owed
    // simply never appeared anywhere and went unclaimed on the next order.
    const cur =
      out.get(s.proveedor_id) ??
      {
        proveedor_id: s.proveedor_id,
        nombre: nombre.get(s.proveedor_id) ?? "—",
        saldo_cents: 0,
        favor_cents: 0,
        facturas: 0,
        vencidas: 0,
      };
    cur.saldo_cents += saldo;
    if (saldo < 0) cur.favor_cents += -saldo;
    cur.facturas += 1;
    const c = vence.get(s.compra_id);
    if (c && c.condicion === "credito" && c.vence_el && c.vence_el.slice(0, 10) < hoy)
      cur.vencidas += 1;
    out.set(s.proveedor_id, cur);
  }
  return [...out.values()].sort((a, b) => b.saldo_cents - a.saldo_cents);
}

/**
 * A product that does not exist yet, born inside the purchase that buys it.
 *
 * "LG Q60 prime" arrives in the shipment and is in no inventory. The old path
 * was leaving the purchase, creating the product in Inventario, coming back and
 * searching for it — four screens for one line. Now the capture creates it in
 * place.
 *
 * What the new product carries, and why:
 * - quantity 0 — stock enters when the purchase is RECEIVED, like every other
 *   line. Creating with stock would double-count on receive.
 * - cost 0 — the purchase line's cost is the cost, and receiving writes the
 *   FIFO layer. Two places stating the cost would disagree by the second buy.
 * - price 0 — "A cotizar". Inventing a sale price at capture time would put a
 *   made-up number in front of customers; the storefront already hides
 *   unpriced products.
 * - the compra's proveedor — the first thing anyone asks about a new part is
 *   who sells it, and this is the moment that answer is certain.
 */
export async function crearProductoEnCompra(
  compraId: string,
  nombre: string,
  inventoryId: string,
): Promise<{ id: string; name: string; sku: string }> {
  await assertPermiso("abastecer");
  // Draft or received: creating a product moves no stock, and the combined
  // case is real — the forgotten line is often a model the shop never carried.
  // Only a cancelled purchase refuses.
  const { data: est } = await insforgeAdmin.database
    .from("compras").select("estado").eq("id", compraId).maybeSingle();
  if (!est || (est as { estado: string }).estado === "cancelada")
    throw new Error("La compra no admite captura");

  const name = nombre.trim();
  if (name.length < 3) throw new Error("Escribe el nombre de la pieza");
  const sku = claveSku(slugify(name));
  if (!sku) throw new Error("El nombre no genera un SKU válido");

  const { data: compra } = await insforgeAdmin.database
    .from("compras")
    .select("proveedor_id")
    .eq("id", compraId)
    .maybeSingle();

  // A duplicate sku in the same inventory is the same part typed twice —
  // point at the existing one instead of minting a twin.
  const { data: existente } = await insforgeAdmin.database
    .from("products")
    .select("id, name")
    .eq("inventory_id", inventoryId)
    .eq("sku", sku)
    .maybeSingle();
  if (existente) {
    throw new Error(
      `Ya existe "${(existente as { name: string }).name}" con ese SKU en este inventario — búscalo arriba`,
    );
  }

  const userId = await assertPermiso("abastecer");
  const { data, error } = await insforgeAdmin.database
    .from("products")
    .insert([
      {
        sku,
        name,
        inventory_id: inventoryId,
        quantity: 0,
        cost_cents: 0,
        price_cents: 0,
        is_active: true,
        proveedor_id: (compra as { proveedor_id: string } | null)?.proveedor_id ?? null,
        created_by: userId,
      },
    ])
    .select("id, name, sku")
    .maybeSingle();
  if (error || !data) throw new Error(error?.message ?? "No se pudo crear el producto");
  return data as { id: string; name: string; sku: string };
}

/**
 * The forgotten line, added after receiving.
 *
 * A received purchase's existing lines are history — their FIFO layers may be
 * partially sold. The RPC therefore only ADDS: movement, layer and first-cost
 * happen atomically for the new line, exactly what receiving did for the rest.
 */
export async function agregarItemRecibida(
  compraId: string,
  productId: string,
  qty: number,
  costoPesos: number,
  precioVentaPesos?: number | null,
): Promise<void> {
  await assertPermiso("abastecer");
  if (!Number.isInteger(qty) || qty <= 0) throw new Error("Cantidad inválida");
  const { error } = await insforgeAdmin.database.rpc("agregar_item_compra_recibida", {
    p_compra_id: compraId,
    p_product_id: productId,
    p_qty: qty,
    p_costo_cents: Math.max(0, toCents(costoPesos || 0)),
  });
  if (error) throw new Error(error.message ?? "No se pudo agregar");
  await ponerPrecioVenta(productId, precioVentaPesos);
}
