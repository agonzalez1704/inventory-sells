-- Ruli only. A piece that is not in Mostrador is sold FROM Mostrador: the sale
-- itself buys it from a supplier (received and unpaid), lowers the almacén it
-- came from, and keeps that almacén's price. The order goes out by WhatsApp.

CREATE SEQUENCE IF NOT EXISTS public.compra_pedido_seq;

ALTER TABLE public.compras
  ADD COLUMN IF NOT EXISTS sale_id             uuid REFERENCES public.sales(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS origen_inventory_id uuid REFERENCES public.inventories(id) ON DELETE SET NULL,
  -- What the supplier quotes back: "C-0012".
  ADD COLUMN IF NOT EXISTS folio_pedido        text,
  ADD COLUMN IF NOT EXISTS wa_estado           text CHECK (wa_estado IN ('enviando', 'enviado', 'error')),
  ADD COLUMN IF NOT EXISTS wa_at               timestamptz,
  ADD COLUMN IF NOT EXISTS wa_error            text,
  ADD COLUMN IF NOT EXISTS respondio_at        timestamptz,
  -- The supplier's conversation in the bandeja.
  ADD COLUMN IF NOT EXISTS wa_clave            text;
CREATE INDEX IF NOT EXISTS compras_sale_idx ON public.compras (sale_id) WHERE sale_id IS NOT NULL;

-- No foreign key on purpose: a second one to products would make every
-- compra_items → products(...) embed ambiguous for PostgREST.
ALTER TABLE public.compra_items ADD COLUMN IF NOT EXISTS origen_product_id uuid;

-- Called by register_sale / register_loan, which already locked the piece and
-- checked its stock. Returns the product the sale line must use.
CREATE OR REPLACE FUNCTION public.comprar_para_venta(
  p_sale_id uuid, p_product_id uuid, p_qty integer, p_proveedor_id uuid, p_uid text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_orig   public.products%ROWTYPE;
  v_mostr  uuid := public.inventario_mostrador();
  v_dest   uuid;
  v_marca  text;
  v_compra uuid;
BEGIN
  SELECT * INTO v_orig FROM public.products WHERE id = p_product_id;
  IF NOT EXISTS (SELECT 1 FROM public.proveedores WHERE id = p_proveedor_id AND is_active) THEN
    RAISE EXCEPTION 'elige a quién se le compra %', v_orig.name USING errcode = '23514';
  END IF;

  SELECT id, brand INTO v_dest, v_marca FROM public.products
   WHERE inventory_id = v_mostr AND sku = v_orig.sku FOR UPDATE;

  IF v_dest IS NULL THEN
    INSERT INTO public.products
      (inventory_id, sku, name, brand, size, color, category, attributes, cost_cents, price_cents,
       quantity, image_url, proveedor_id, enlace_proveedor, created_by)
    VALUES
      (v_mostr, v_orig.sku, v_orig.name, v_orig.brand, v_orig.size, v_orig.color, v_orig.category,
       v_orig.attributes - 'ventas_anuales', v_orig.cost_cents, v_orig.price_cents,
       0, v_orig.image_url, v_orig.proveedor_id, v_orig.enlace_proveedor, p_uid)
    RETURNING id INTO v_dest;
    -- The insert triggers guess the family from the name; the catalog knows.
    UPDATE public.products n SET
      familia = v_orig.familia, familia_fija = v_orig.familia_fija, sistema = v_orig.sistema,
      descripcion = v_orig.descripcion, conversion_grupo = v_orig.conversion_grupo,
      numeros_originales = v_orig.numeros_originales
    WHERE n.id = v_dest;
    INSERT INTO public.product_tags (product_id, tag_id, condicion, cilindrada)
    SELECT v_dest, pt.tag_id, pt.condicion, pt.cilindrada
      FROM public.product_tags pt WHERE pt.product_id = v_orig.id
    ON CONFLICT DO NOTHING;
  ELSIF nullif(btrim(v_marca), '') IS NOT NULL AND nullif(btrim(v_orig.brand), '') IS NOT NULL
        AND upper(btrim(v_marca)) <> upper(btrim(v_orig.brand)) THEN
    -- 1032 is GROB in Mostrador and EAGLE in Guadalajara: two different parts
    -- under one number. The line keeps its own row so the ticket names the
    -- right one; stock and purchase come out the same.
    v_dest := v_orig.id;
  END IF;

  SELECT id INTO v_compra FROM public.compras
   WHERE sale_id = p_sale_id AND proveedor_id = p_proveedor_id AND origen_inventory_id = v_orig.inventory_id;
  IF v_compra IS NULL THEN
    -- total_factura_cents stays 0: the balance reads the lines, so a cost filled
    -- in later is owed without touching anything else.
    INSERT INTO public.compras
      (proveedor_id, fecha_ingreso, estado, recibida_at, created_by, sale_id, origen_inventory_id, folio_pedido)
    VALUES
      (p_proveedor_id, (now() AT TIME ZONE 'America/Mexico_City')::date, 'recibida', now(), p_uid, p_sale_id,
       v_orig.inventory_id, 'C-' || lpad(nextval('public.compra_pedido_seq')::text, 4, '0'))
    RETURNING id INTO v_compra;
  END IF;

  INSERT INTO public.compra_items (compra_id, product_id, qty, costo_unitario_cents, origen_product_id)
  VALUES (v_compra, v_dest, p_qty, v_orig.cost_cents, v_orig.id)
  ON CONFLICT (compra_id, product_id) DO UPDATE SET qty = compra_items.qty + EXCLUDED.qty;

  PERFORM public.consumir_capas_fifo(v_orig.id, p_qty);
  INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, note, created_by)
  VALUES (v_orig.id, -p_qty, 'traspaso', v_compra, 'Se compró para una venta', p_uid),
         (v_dest, p_qty, 'purchase', v_compra, NULL, p_uid);

  -- Already used up by this sale, so FIFO never hands it to another one.
  INSERT INTO public.costo_capas (product_id, compra_id, qty_inicial, qty_restante, costo_unitario_cents)
  VALUES (v_dest, v_compra, p_qty, 0, v_orig.cost_cents);

  UPDATE public.products SET cost_cents = v_orig.cost_cents
   WHERE id = v_dest AND cost_cents = 0 AND v_orig.cost_cents > 0;
  RETURN v_dest;
END;
$function$;
REVOKE ALL ON FUNCTION public.comprar_para_venta(uuid, uuid, integer, uuid, text) FROM PUBLIC, anon, authenticated;

-- "Falta costo": the dueño fills what the almacén's row did not know.
CREATE OR REPLACE FUNCTION public.compra_poner_costo(p_item_id uuid, p_costo_cents integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_item public.compra_items%ROWTYPE;
BEGIN
  IF NOT public.tiene_permiso('abastecer') THEN
    RAISE EXCEPTION 'sin permiso para poner costos' USING errcode = '42501';
  END IF;
  IF p_costo_cents IS NULL OR p_costo_cents <= 0 THEN RAISE EXCEPTION 'escribe el costo'; END IF;
  SELECT ci.* INTO v_item FROM public.compra_items ci
    JOIN public.compras c ON c.id = ci.compra_id
   WHERE ci.id = p_item_id AND c.sale_id IS NOT NULL AND c.estado = 'recibida' FOR UPDATE OF ci;
  IF NOT FOUND THEN RAISE EXCEPTION 'esa pieza no es de una compra de venta'; END IF;
  IF v_item.costo_unitario_cents > 0 THEN RAISE EXCEPTION 'esa pieza ya tiene costo'; END IF;

  UPDATE public.compra_items SET costo_unitario_cents = p_costo_cents WHERE id = p_item_id;
  UPDATE public.costo_capas SET costo_unitario_cents = p_costo_cents
   WHERE compra_id = v_item.compra_id AND product_id = v_item.product_id;
  -- The sale line had no cost and reads the product's, so it picks this up too.
  UPDATE public.products SET cost_cents = p_costo_cents
   WHERE id IN (v_item.product_id, v_item.origen_product_id) AND cost_cents = 0;
END;
$function$;
REVOKE ALL ON FUNCTION public.compra_poner_costo(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compra_poner_costo(uuid, integer) TO authenticated;


-- register_sale / register_loan: an item may carry proveedor_id.
CREATE OR REPLACE FUNCTION public.register_sale(p_items jsonb, p_payment_method text DEFAULT 'efectivo'::text, p_customer_name text DEFAULT NULL::text, p_customer_id uuid DEFAULT NULL::uuid, p_pagos jsonb DEFAULT NULL::jsonb, p_descuento_pct numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid        text := public.requesting_user_id();
  v_sale_id    uuid;
  v_item       jsonb;
  v_product    public.products%ROWTYPE;
  v_qty        int;
  v_unit       int;
  v_line_total int;
  v_total      int := 0;
  v_cust_name  text := p_customer_name;
  v_npagos     int := 0;
  v_suma       int := 0;
  v_metodo     text := p_payment_method;
  v_costo      bigint;
  v_saldo_usa  int := 0;
  v_saldo_hay  int;
  v_sys        boolean;
  v_pct        numeric;
  v_origen     text;
  v_vende      uuid;
  v_compra     boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING errcode = '28000';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'no items';
  END IF;

  IF p_pagos IS NOT NULL AND jsonb_typeof(p_pagos) = 'array' THEN
    v_npagos := jsonb_array_length(p_pagos);
    SELECT coalesce(sum((x->>'monto_cents')::int), 0) INTO v_suma
      FROM jsonb_array_elements(p_pagos) x;
  END IF;

  IF v_npagos = 1 THEN
    SELECT (x->>'metodo') INTO v_metodo FROM jsonb_array_elements(p_pagos) x LIMIT 1;
  ELSIF v_npagos > 1 THEN
    v_metodo := 'mixto';
  END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT nombre INTO v_cust_name FROM public.customers WHERE id = p_customer_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cliente no encontrado';
    END IF;
  END IF;

  SELECT d.pct, d.origen INTO v_pct, v_origen FROM public.descuento_de_venta(p_customer_id, p_descuento_pct) d;

  INSERT INTO public.sales (payment_method, customer_name, customer_id, sold_by, total_cents, descuento_pct, descuento_origen)
  VALUES (v_metodo, v_cust_name, p_customer_id, v_uid, 0, v_pct, v_origen)
  RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := (v_item->>'qty')::int;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid qty for item %', v_item;
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = (v_item->>'product_id')::uuid
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'product % not found', v_item->>'product_id';
    END IF;
    IF v_product.quantity < v_qty THEN
      RAISE EXCEPTION 'insufficient stock for % (have %, need %)',
        v_product.sku, v_product.quantity, v_qty USING errcode = '23514';
    END IF;

    v_unit := public.precio_unitario(p_customer_id, v_product.id, v_product.price_cents, v_pct, CASE WHEN p_descuento_pct IS NOT NULL THEN 'manual' ELSE v_origen END);
    v_line_total := v_unit * v_qty;
    v_total := v_total + v_line_total;

    -- Not in Mostrador: it is bought from the supplier and leaves from there.
    -- The price stays the one of the almacén it came from.
    v_vende := v_product.id;
    v_compra := NULLIF(v_item->>'proveedor_id', '') IS NOT NULL
                AND v_product.inventory_id <> public.inventario_mostrador();
    IF v_compra THEN
      v_vende := public.comprar_para_venta(v_sale_id, v_product.id, v_qty, (v_item->>'proveedor_id')::uuid, v_uid);
    END IF;

    -- FIFO: these specific pieces cost this much. A bought piece costs what its
    -- purchase says; unknown stays NULL and reads the product's cost later.
    v_costo := CASE WHEN v_compra THEN NULLIF(v_product.cost_cents::bigint * v_qty, 0)
                    ELSE public.consumir_capas_fifo(v_product.id, v_qty) END;

    -- One from Mostrador and two bought at the same price are one line.
    UPDATE public.sale_items
       SET qty = qty + v_qty, line_total_cents = line_total_cents + v_line_total,
           costo_total_cents = costo_total_cents + v_costo
     WHERE sale_id = v_sale_id AND product_id = v_vende AND unit_price_cents = v_unit
       AND precio_lista_cents = v_product.price_cents;
    IF NOT FOUND THEN
      INSERT INTO public.sale_items
        (sale_id, product_id, qty, unit_price_cents, line_total_cents, costo_total_cents, precio_lista_cents)
      VALUES (v_sale_id, v_vende, v_qty, v_unit, v_line_total, v_costo, v_product.price_cents);
    END IF;

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_vende, -v_qty, 'sale', v_sale_id, v_uid);
  END LOOP;

  UPDATE public.sales SET total_cents = v_total WHERE id = v_sale_id;

  IF v_npagos > 1 THEN
    IF v_suma <> v_total THEN
      RAISE EXCEPTION 'los pagos suman % y la venta es de % — deben coincidir',
        v_suma, v_total USING errcode = '23514';
    END IF;
    INSERT INTO public.sale_pagos (sale_id, monto_cents, metodo, created_by)
    SELECT v_sale_id, (x->>'monto_cents')::int, (x->>'metodo'), v_uid
      FROM jsonb_array_elements(p_pagos) x;
  END IF;

  -- ---- Store credit ----
  -- Read from p_pagos regardless of how many entries there are: a sale paid
  -- entirely with credit arrives as a single payment, and that case writes no
  -- sale_pagos row, so the ledger movement below is the only record of it.
  IF p_pagos IS NOT NULL AND jsonb_typeof(p_pagos) = 'array' THEN
    SELECT coalesce(sum((x->>'monto_cents')::int), 0) INTO v_saldo_usa
      FROM jsonb_array_elements(p_pagos) x
     WHERE x->>'metodo' = 'saldo';
  END IF;

  IF v_saldo_usa > 0 THEN
    IF p_customer_id IS NULL THEN
      RAISE EXCEPTION 'para pagar con saldo hay que elegir al cliente';
    END IF;
    IF v_npagos = 1 AND v_saldo_usa <> v_total THEN
      RAISE EXCEPTION 'el saldo cubre % y la venta es de %', v_saldo_usa, v_total USING errcode = '23514';
    END IF;

    SELECT is_system INTO v_sys FROM public.customers WHERE id = p_customer_id FOR UPDATE;
    IF coalesce(v_sys, false) THEN
      RAISE EXCEPTION 'Mostrador no tiene saldo: elige al cliente registrado';
    END IF;

    v_saldo_hay := public.saldo_de_cliente(p_customer_id);
    IF v_saldo_usa > v_saldo_hay THEN
      RAISE EXCEPTION 'el saldo a favor es de % y se quieren usar %',
        v_saldo_hay, v_saldo_usa USING errcode = '23514';
    END IF;

    INSERT INTO public.saldo_movimientos
      (customer_id, monto_cents, origen, sale_id, motivo, created_by)
    VALUES (p_customer_id, -v_saldo_usa, 'venta', v_sale_id, 'Pago con saldo', v_uid);
  END IF;

  RETURN v_sale_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.register_loan(p_items jsonb, p_customer_id uuid DEFAULT NULL::uuid, p_note text DEFAULT NULL::text, p_descuento_pct numeric DEFAULT NULL::numeric, p_importe_cents integer DEFAULT NULL::integer, p_autorizacion_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid          text := public.requesting_user_id();
  v_sale_id      uuid;
  v_item         jsonb;
  v_product      public.products%ROWTYPE;
  v_qty          int;
  v_unit         int;
  v_line_total   int;
  v_total        int := 0;
  v_cust         public.customers%ROWTYPE;
  v_exige        boolean;
  v_nota         text := NULLIF(btrim(p_note), '');
  v_bloqueo      text;
  v_pct          numeric;
  v_origen       text;
  v_vende        uuid;
  v_compra       boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING errcode = '28000';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'no items';
  END IF;
  IF p_importe_cents IS NOT NULL AND p_importe_cents <= 0 THEN
    RAISE EXCEPTION 'importe inválido' USING errcode = '23514';
  END IF;

  SELECT coalesce(fiado_exige_cliente, true) INTO v_exige
  FROM public.config_negocio WHERE id = 1;
  v_exige := coalesce(v_exige, true);

  IF p_customer_id IS NULL THEN
    IF v_exige THEN
      RAISE EXCEPTION 'un crédito necesita cliente: elige a quién se le fía'
        USING errcode = '23514';
    END IF;
    SELECT * INTO v_cust FROM public.customers WHERE is_system ORDER BY created_at LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'no existe el cliente Mostrador' USING errcode = '23514';
    END IF;
  ELSE
    SELECT * INTO v_cust FROM public.customers WHERE id = p_customer_id;
    IF NOT FOUND OR NOT v_cust.is_active THEN
      RAISE EXCEPTION 'cliente no encontrado o inactivo' USING errcode = '23514';
    END IF;
  END IF;

  IF v_cust.is_system THEN
    IF v_exige THEN
      RAISE EXCEPTION 'no se puede fiar a Mostrador: registra al cliente'
        USING errcode = '23514';
    END IF;
    IF v_nota IS NULL OR length(v_nota) < 5 THEN
      RAISE EXCEPTION 'fiado a Mostrador: escribe en la nota quién debe (nombre, teléfono o seña)'
        USING errcode = '23514';
    END IF;
  END IF;

  SELECT d.pct, d.origen INTO v_pct, v_origen FROM public.descuento_de_venta(v_cust.id, p_descuento_pct) d;

  INSERT INTO public.sales (status, payment_method, note, customer_id, customer_name, sold_by, total_cents, descuento_pct, descuento_origen, importe_cents)
  VALUES ('pending', NULL, v_nota, v_cust.id, v_cust.nombre, v_uid, 0, v_pct, v_origen, p_importe_cents)
  RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := (v_item->>'qty')::int;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid qty for item %', v_item;
    END IF;

    SELECT * INTO v_product FROM public.products
    WHERE id = (v_item->>'product_id')::uuid FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'product % not found', v_item->>'product_id';
    END IF;
    IF v_product.quantity < v_qty THEN
      RAISE EXCEPTION 'insufficient stock for % (have %, need %)',
        v_product.sku, v_product.quantity, v_qty USING errcode = '23514';
    END IF;

    v_unit := public.precio_unitario(v_cust.id, v_product.id, v_product.price_cents, v_pct, CASE WHEN p_descuento_pct IS NOT NULL THEN 'manual' ELSE v_origen END);
    v_line_total := v_unit * v_qty;
    v_total := v_total + v_line_total;

    -- Not in Mostrador: it is bought from the supplier and leaves from there.
    -- The price stays the one of the almacén it came from.
    v_vende := v_product.id;
    v_compra := NULLIF(v_item->>'proveedor_id', '') IS NOT NULL
                AND v_product.inventory_id <> public.inventario_mostrador();
    IF v_compra THEN
      v_vende := public.comprar_para_venta(v_sale_id, v_product.id, v_qty, (v_item->>'proveedor_id')::uuid, v_uid);
    END IF;

    UPDATE public.sale_items
       SET qty = qty + v_qty, line_total_cents = line_total_cents + v_line_total
     WHERE sale_id = v_sale_id AND product_id = v_vende AND unit_price_cents = v_unit
       AND precio_lista_cents = v_product.price_cents;
    IF NOT FOUND THEN
      INSERT INTO public.sale_items (sale_id, product_id, qty, unit_price_cents, line_total_cents, precio_lista_cents)
      VALUES (v_sale_id, v_vende, v_qty, v_unit, v_line_total, v_product.price_cents);
    END IF;

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_vende, -v_qty, 'sale', v_sale_id, v_uid);
  END LOOP;

  IF p_importe_cents IS NOT NULL AND p_importe_cents < v_total THEN
    RAISE EXCEPTION 'el importe ($%) debe cubrir la nota ($%)',
      round(p_importe_cents / 100.0, 2), round(v_total / 100.0, 2) USING errcode = '23514';
  END IF;

  IF p_importe_cents IS NULL THEN
    v_bloqueo := public.credito_bloqueo(v_cust.id, v_total);
    -- Accepted for this customer, this seller and exactly this total; used once.
    IF v_bloqueo IS NOT NULL AND p_autorizacion_id IS NOT NULL THEN
      UPDATE public.autorizaciones_credito
         SET estado = 'usada', sale_id = v_sale_id
       WHERE id = p_autorizacion_id AND estado = 'aceptada'
         AND customer_id = v_cust.id AND vendedor_id = v_uid
         AND monto_cents = v_total AND resuelta_at > now() - interval '1 day';
      IF FOUND THEN
        PERFORM public.credito_log(v_cust.id, v_sale_id, p_autorizacion_id, 'autorizacion_usada',
          NULL, v_total, v_bloqueo);
        v_bloqueo := NULL;
      END IF;
    END IF;
    IF v_bloqueo IS NOT NULL THEN
      RAISE EXCEPTION 'crédito bloqueado: %', v_bloqueo USING errcode = '23514';
    END IF;
  END IF;

  UPDATE public.sales SET total_cents = v_total WHERE id = v_sale_id;
  RETURN v_sale_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancelar_compra(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_estado text;
  v_sale   uuid;
  v_uid    text := coalesce(public.requesting_user_id(), 'sistema');
BEGIN
  SELECT estado, sale_id INTO v_estado, v_sale FROM public.compras WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'compra no encontrada'; END IF;
  IF v_estado = 'cancelada' THEN RAISE EXCEPTION 'la compra ya está cancelada'; END IF;

  IF v_estado = 'recibida' AND v_sale IS NOT NULL THEN
    -- Born from a sale: voiding the sale left the pieces in Mostrador, and
    -- cancelling sends them back to the almacén they came from.
    IF EXISTS (SELECT 1 FROM public.sales WHERE id = v_sale AND status <> 'void') THEN
      RAISE EXCEPTION 'esta compra es de una venta: anula primero la venta';
    END IF;
    DELETE FROM public.costo_capas WHERE compra_id = p_id;
    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    SELECT ci.product_id, -ci.qty, 'purchase_cancel', p_id, v_uid
      FROM public.compra_items ci WHERE ci.compra_id = p_id;
    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    SELECT ci.origen_product_id, ci.qty, 'traspaso', p_id, v_uid
      FROM public.compra_items ci WHERE ci.compra_id = p_id AND ci.origen_product_id IS NOT NULL;
  ELSIF v_estado = 'recibida' THEN
    IF EXISTS (SELECT 1 FROM public.costo_capas
                WHERE compra_id = p_id AND qty_restante < qty_inicial) THEN
      RAISE EXCEPTION 'no se puede cancelar: ya se vendió mercancía de esta compra';
    END IF;
    DELETE FROM public.costo_capas WHERE compra_id = p_id;

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    SELECT ci.product_id, -ci.qty, 'purchase_cancel', p_id, v_uid
      FROM public.compra_items ci WHERE ci.compra_id = p_id;
  END IF;

  UPDATE public.compras SET estado = 'cancelada' WHERE id = p_id;
END;
$function$;

-- The same part can now be two lines of one sale (1 at Mostrador's price, 2 at
-- Guadalajara's): returns and warranties add them up and use their average price.
CREATE OR REPLACE FUNCTION public.devolver_items(p_sale_id uuid, p_items jsonb, p_metodo text, p_motivo text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid    text := public.requesting_user_id();
  v_status text;
  v_item   jsonb;
  v_pid    uuid;
  v_qty    int;
  v_sold   int;
  v_unit   int;
  v_prev   int;
  v_total  int := 0;
  v_devid  uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING errcode = '28000';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'solo administradores pueden hacer devoluciones' USING errcode = '42501';
  END IF;
  IF p_metodo IS NULL OR p_metodo NOT IN ('efectivo','tarjeta','transferencia','otro') THEN
    RAISE EXCEPTION 'método inválido';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'no items';
  END IF;

  SELECT status INTO v_status FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venta no encontrada';
  END IF;
  IF v_status <> 'completed' THEN
    RAISE EXCEPTION 'solo se devuelven ventas cerradas (status %)', v_status;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_pid := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'qty')::int;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'cantidad inválida';
    END IF;

    SELECT sum(qty)::int, round(sum(line_total_cents)::numeric / sum(qty))::int INTO v_sold, v_unit
    FROM public.sale_items WHERE sale_id = p_sale_id AND product_id = v_pid;
    IF v_sold IS NULL THEN
      RAISE EXCEPTION 'ese producto no está en la venta';
    END IF;

    SELECT COALESCE(SUM(di.qty), 0) INTO v_prev
    FROM public.devolucion_items di
    JOIN public.devoluciones d ON d.id = di.devolucion_id
    WHERE d.sale_id = p_sale_id AND di.product_id = v_pid;

    IF v_qty > v_sold - v_prev THEN
      RAISE EXCEPTION 'la devolución excede lo vendido (vendido %, ya devuelto %)', v_sold, v_prev;
    END IF;

    v_total := v_total + v_unit * v_qty;
  END LOOP;

  INSERT INTO public.devoluciones (sale_id, monto_cents, metodo, motivo, created_by)
  VALUES (p_sale_id, v_total, p_metodo, NULLIF(btrim(p_motivo), ''), v_uid)
  RETURNING id INTO v_devid;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_pid := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'qty')::int;
    SELECT round(sum(line_total_cents)::numeric / sum(qty))::int INTO v_unit
    FROM public.sale_items WHERE sale_id = p_sale_id AND product_id = v_pid;

    INSERT INTO public.devolucion_items (devolucion_id, product_id, qty, unit_price_cents)
    VALUES (v_devid, v_pid, v_qty, v_unit);

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_pid, v_qty, 'return', p_sale_id, v_uid);
  END LOOP;

  RETURN v_devid;
END;
$function$;

CREATE OR REPLACE FUNCTION public.registrar_garantia_cliente(p_sale_id uuid, p_product_id uuid, p_qty integer, p_motivo text, p_reingresa boolean, p_propuesta text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid    text := public.requesting_user_id();
  v_status text;
  v_cust   uuid;
  v_sys    boolean;
  v_sold   int;
  v_unit   int;
  v_prev   int;
  v_monto  int;
  v_gid    uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING errcode = '28000';
  END IF;
  IF NOT public.tiene_permiso('pos_vender') THEN
    RAISE EXCEPTION 'sin permiso para registrar garantías' USING errcode = '42501';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'cantidad inválida';
  END IF;
  IF p_propuesta IS NOT NULL AND p_propuesta NOT IN ('saldo','cambio','devolucion') THEN
    RAISE EXCEPTION 'propuesta inválida: %', p_propuesta;
  END IF;

  SELECT status, customer_id INTO v_status, v_cust
  FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venta no encontrada';
  END IF;
  IF v_status <> 'completed' THEN
    RAISE EXCEPTION 'solo hay garantía sobre ventas cerradas (status %)', v_status;
  END IF;
  IF v_cust IS NULL THEN
    RAISE EXCEPTION 'la venta no tiene cliente: una garantía se resuelve con una persona';
  END IF;
  SELECT is_system INTO v_sys FROM public.customers WHERE id = v_cust;
  IF coalesce(v_sys, false) THEN
    RAISE EXCEPTION 'Mostrador no puede reclamar garantía: reasigna la venta al cliente';
  END IF;

  SELECT sum(qty)::int, round(sum(line_total_cents)::numeric / sum(qty))::int INTO v_sold, v_unit
  FROM public.sale_items WHERE sale_id = p_sale_id AND product_id = p_product_id;
  IF v_sold IS NULL THEN
    RAISE EXCEPTION 'ese producto no está en la venta';
  END IF;

  SELECT coalesce(sum(qty), 0) INTO v_prev
  FROM public.garantias_cliente
  WHERE sale_id = p_sale_id AND product_id = p_product_id AND estado <> 'rechazada';

  IF p_qty > v_sold - v_prev THEN
    RAISE EXCEPTION 'la garantía excede lo vendido (vendido %, ya en garantía %)', v_sold, v_prev;
  END IF;

  v_monto := v_unit * p_qty;

  INSERT INTO public.garantias_cliente
    (sale_id, customer_id, product_id, qty, monto_cents, motivo,
     reingresa_stock, estado, resolucion_propuesta, created_by)
  VALUES
    (p_sale_id, v_cust, p_product_id, p_qty, v_monto, NULLIF(btrim(p_motivo), ''),
     coalesce(p_reingresa, false), 'pendiente', p_propuesta, v_uid)
  RETURNING id INTO v_gid;

  -- Stock moves on receipt, not on approval. The movements_apply trigger adds
  -- the delta to products.quantity — no manual UPDATE here or it counts twice.
  IF coalesce(p_reingresa, false) THEN
    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (p_product_id, p_qty, 'return', p_sale_id, v_uid);
  END IF;

  RETURN v_gid;
END;
$function$;

NOTIFY pgrst, 'reload schema';
