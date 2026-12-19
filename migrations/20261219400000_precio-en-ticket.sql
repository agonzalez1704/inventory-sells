-- Ruli, the seller at the till: a discount up to what "Taller" gets, and a
-- higher price for one piece on this ticket only. The product never changes;
-- sale_items keeps both what was charged and the catalog price.

-- The price typed at the till for one line, or the normal one. Only upwards:
-- going down is the discount's job, and that one has a cap.
CREATE OR REPLACE FUNCTION public.precio_en_ticket(p_item jsonb, p_nombre text, p_lista integer, p_normal integer)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_precio int := (p_item->>'precio_cents')::int;
  v_minimo int := greatest(p_lista, p_normal);
BEGIN
  IF v_precio IS NULL THEN RETURN p_normal; END IF;
  IF v_precio < v_minimo THEN
    RAISE EXCEPTION 'el precio de "%" no puede ser menor a $%. Para bajarlo usa el descuento',
      p_nombre, to_char(v_minimo / 100.0, 'FM999,999,990.00') USING errcode = '23514';
  END IF;
  RETURN v_precio;
END;
$function$;
REVOKE ALL ON FUNCTION public.precio_en_ticket(jsonb, text, integer, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.descuento_de_venta(p_customer_id uuid, p_manual numeric)
 RETURNS TABLE(pct numeric, origen text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_pct  numeric;
  v_tipo text;
  v_tope numeric;
BEGIN
  IF p_manual IS NOT NULL THEN
    IF p_manual < 0 OR p_manual > 100 THEN
      RAISE EXCEPTION 'descuento inválido: %', p_manual USING errcode = '23514';
    END IF;
    -- The owner has no cap; everyone else stops at what Taller gets.
    IF NOT public.is_admin() THEN
      SELECT coalesce(max(t.descuento_pct), 0) INTO v_tope FROM public.precios_tipo t WHERE t.tipo = 'taller';
      IF p_manual > v_tope THEN
        RAISE EXCEPTION 'el descuento máximo es %, el de Taller', v_tope::float || '%' USING errcode = '42501';
      END IF;
    END IF;
    RETURN QUERY SELECT p_manual, CASE WHEN p_manual > 0 THEN 'manual' END;
    RETURN;
  END IF;

  SELECT c.descuento_pct, c.tipo INTO v_pct, v_tipo
  FROM public.customers c
  WHERE c.id = p_customer_id AND NOT c.is_system;

  IF coalesce(v_pct, 0) > 0 THEN
    RETURN QUERY SELECT v_pct, 'cliente'::text;
    RETURN;
  END IF;

  SELECT t.descuento_pct INTO v_pct FROM public.precios_tipo t WHERE t.tipo = v_tipo;
  v_pct := coalesce(v_pct, 0);
  RETURN QUERY SELECT v_pct, CASE WHEN v_tipo IN ('mayoreo', 'tecnico', 'taller') THEN 'tipo' END;
END;
$function$;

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

    v_unit := public.precio_en_ticket(v_item, v_product.name, v_product.price_cents,
      public.precio_unitario(p_customer_id, v_product.id, v_product.price_cents, v_pct, CASE WHEN p_descuento_pct IS NOT NULL THEN 'manual' ELSE v_origen END));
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

    v_unit := public.precio_en_ticket(v_item, v_product.name, v_product.price_cents,
      public.precio_unitario(v_cust.id, v_product.id, v_product.price_cents, v_pct, CASE WHEN p_descuento_pct IS NOT NULL THEN 'manual' ELSE v_origen END));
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

CREATE OR REPLACE FUNCTION public.solicitar_autorizacion_credito(p_customer_id uuid, p_items jsonb, p_descuento_pct numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_origen text;
  v_uid    text := public.requesting_user_id();
  v_cust   public.customers%ROWTYPE;
  v_pct    numeric;
  v_monto  bigint;
  v_motivo text;
  e        record;
  v_id     uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'no items';
  END IF;
  SELECT * INTO v_cust FROM public.customers WHERE id = p_customer_id;
  IF NOT FOUND OR v_cust.is_system OR NOT v_cust.is_active THEN
    RAISE EXCEPTION 'cliente no encontrado' USING errcode = '23514';
  END IF;

  -- Same total register_loan will compute.
  SELECT d.pct, d.origen INTO v_pct, v_origen FROM public.descuento_de_venta(v_cust.id, p_descuento_pct) d;
  SELECT sum(public.precio_en_ticket(i, p.name, p.price_cents,
           public.precio_unitario(v_cust.id, p.id, p.price_cents, v_pct, CASE WHEN p_descuento_pct IS NOT NULL THEN 'manual' ELSE v_origen END))::bigint * (i->>'qty')::int)
    INTO v_monto
    FROM jsonb_array_elements(p_items) i
    JOIN public.products p ON p.id = (i->>'product_id')::uuid;
  IF v_monto IS NULL THEN RAISE EXCEPTION 'productos no encontrados'; END IF;

  v_motivo := public.credito_bloqueo(v_cust.id, v_monto);
  IF v_motivo IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO e FROM public.credito_estado(v_cust.id);

  -- One open request per seller and customer: a new cart replaces the old one.
  UPDATE public.autorizaciones_credito SET estado = 'cancelada'
   WHERE vendedor_id = v_uid AND customer_id = v_cust.id AND estado = 'pendiente';

  INSERT INTO public.autorizaciones_credito
    (customer_id, vendedor_id, items, descuento_pct, monto_cents, deuda_cents, limite_cents, motivo)
  VALUES (v_cust.id, v_uid, p_items, p_descuento_pct, v_monto, e.deuda_cents, e.limite_cents, v_motivo)
  RETURNING id INTO v_id;

  PERFORM public.credito_log(v_cust.id, NULL, v_id, 'autorizacion_solicitada',
    e.deuda_cents, e.deuda_cents + v_monto, v_motivo);
  RETURN v_id;
END;
$function$;

-- Changing the pieces of a sale keeps the price the customer was given for the
-- pieces that stay; it used to put every line back at the catalog price.
CREATE OR REPLACE FUNCTION public.editar_items(p_sale_id uuid, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid     text := public.requesting_user_id();
  v_status  text;
  v_old     record;
  v_item    jsonb;
  v_product public.products%ROWTYPE;
  v_qty     int;
  v_line    int;
  v_total   int := 0;
  v_antes   jsonb;
  v_unit    int;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING errcode = '28000';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'no items';
  END IF;

  SELECT status INTO v_status FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venta no encontrada';
  END IF;
  IF v_status = 'void' THEN
    RAISE EXCEPTION 'la venta está cancelada';
  END IF;

  SELECT jsonb_object_agg(x.product_id, jsonb_build_object('unit', x.unit, 'lista', x.lista)) INTO v_antes
    FROM (SELECT product_id, round(sum(line_total_cents)::numeric / sum(qty))::int AS unit, max(precio_lista_cents) AS lista
            FROM public.sale_items WHERE sale_id = p_sale_id AND product_id IS NOT NULL GROUP BY product_id) x;

  -- 1. Restore stock for the current items (the ledger trigger updates quantity).
  FOR v_old IN SELECT product_id, qty FROM public.sale_items WHERE sale_id = p_sale_id
  LOOP
    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_old.product_id, v_old.qty, 'return', p_sale_id, v_uid);
  END LOOP;
  DELETE FROM public.sale_items WHERE sale_id = p_sale_id;

  -- 2. Take the new items (stock now reflects the restored quantities).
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

    v_unit := coalesce(NULLIF((v_antes->v_product.id::text->>'unit')::int, 0), v_product.price_cents);
    v_line := v_unit * v_qty;
    v_total := v_total + v_line;

    INSERT INTO public.sale_items (sale_id, product_id, qty, unit_price_cents, line_total_cents, precio_lista_cents)
    VALUES (p_sale_id, v_product.id, v_qty, v_unit, v_line,
            coalesce((v_antes->v_product.id::text->>'lista')::int, v_product.price_cents));

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_product.id, -v_qty, 'sale', p_sale_id, v_uid);
  END LOOP;

  UPDATE public.sales SET total_cents = v_total WHERE id = p_sale_id;
  RETURN p_sale_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.editar_fiado(p_sale_id uuid, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid     text := public.requesting_user_id();
  v_status  text;
  v_old     record;
  v_item    jsonb;
  v_product public.products%ROWTYPE;
  v_qty     int;
  v_line    int;
  v_total   int := 0;
  v_antes   jsonb;
  v_unit    int;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING errcode = '28000';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'no items';
  END IF;

  SELECT status INTO v_status FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fiado no encontrado';
  END IF;
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'solo fiados pendientes (status %)', v_status;
  END IF;

  SELECT jsonb_object_agg(x.product_id, jsonb_build_object('unit', x.unit, 'lista', x.lista)) INTO v_antes
    FROM (SELECT product_id, round(sum(line_total_cents)::numeric / sum(qty))::int AS unit, max(precio_lista_cents) AS lista
            FROM public.sale_items WHERE sale_id = p_sale_id AND product_id IS NOT NULL GROUP BY product_id) x;

  -- 1. Restore stock for the current items (the ledger trigger updates quantity).
  FOR v_old IN SELECT product_id, qty FROM public.sale_items WHERE sale_id = p_sale_id
  LOOP
    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_old.product_id, v_old.qty, 'return', p_sale_id, v_uid);
  END LOOP;
  DELETE FROM public.sale_items WHERE sale_id = p_sale_id;

  -- 2. Take the new items (stock now reflects the restored quantities).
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

    v_unit := coalesce(NULLIF((v_antes->v_product.id::text->>'unit')::int, 0), v_product.price_cents);
    v_line := v_unit * v_qty;
    v_total := v_total + v_line;

    INSERT INTO public.sale_items (sale_id, product_id, qty, unit_price_cents, line_total_cents, precio_lista_cents)
    VALUES (p_sale_id, v_product.id, v_qty, v_unit, v_line,
            coalesce((v_antes->v_product.id::text->>'lista')::int, v_product.price_cents));

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_product.id, -v_qty, 'sale', p_sale_id, v_uid);
  END LOOP;

  UPDATE public.sales SET total_cents = v_total WHERE id = p_sale_id;
  RETURN p_sale_id;
END;
$function$;

NOTIFY pgrst, 'reload schema';
