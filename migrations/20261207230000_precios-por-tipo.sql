-- Prices by customer type (Ruli). The owner sets a % off the list price per
-- type, and may pin an exact price for a product and type; the pinned price
-- wins over the %. A customer's own % (customers.descuento_pct) wins over
-- their type, and an admin's manual % wins over everything. "publico" is the
-- list price and has no row.

CREATE TABLE IF NOT EXISTS public.precios_tipo (
  tipo          text PRIMARY KEY CHECK (tipo IN ('mayoreo', 'tecnico', 'taller')),
  descuento_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (descuento_pct >= 0 AND descuento_pct <= 100),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.precios_tipo (tipo) VALUES ('mayoreo'), ('tecnico'), ('taller')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.precios_tipo_producto (
  product_id  uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  tipo        text NOT NULL CHECK (tipo IN ('mayoreo', 'tecnico', 'taller')),
  price_cents int  NOT NULL CHECK (price_cents > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, tipo)
);

-- Read by the server only (service role); written by server actions that check
-- the permission first.
ALTER TABLE public.precios_tipo ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.precios_tipo_producto ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.precios_tipo, public.precios_tipo_producto FROM anon, authenticated;

ALTER TABLE public.sales DROP CONSTRAINT IF EXISTS sales_descuento_origen_check;
ALTER TABLE public.sales ADD CONSTRAINT sales_descuento_origen_check
  CHECK (descuento_origen = ANY (ARRAY['cliente', 'manual', 'tipo']));

-- The sale-wide %: manual (admin) > the customer's own > their type's.
CREATE OR REPLACE FUNCTION public.descuento_de_venta(p_customer_id uuid, p_manual numeric)
 RETURNS TABLE(pct numeric, origen text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_pct  numeric;
  v_tipo text;
BEGIN
  IF p_manual IS NOT NULL THEN
    IF NOT public.is_admin() THEN
      RAISE EXCEPTION 'solo un administrador puede dar descuento a mano' USING errcode = '42501';
    END IF;
    IF p_manual < 0 OR p_manual > 100 THEN
      RAISE EXCEPTION 'descuento inválido: %', p_manual USING errcode = '23514';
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

-- One product's price for a customer. A pinned price for their type applies
-- only when the sale-wide % came from the type (origen 'tipo'); a manual or
-- customer % applies flat.
CREATE OR REPLACE FUNCTION public.precio_unitario(
  p_customer_id uuid, p_product_id uuid, p_lista int, p_pct numeric, p_origen text
) RETURNS int
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    CASE WHEN p_origen = 'tipo' THEN (
      SELECT x.price_cents
        FROM public.precios_tipo_producto x
        JOIN public.customers c ON c.tipo = x.tipo
       WHERE c.id = p_customer_id AND x.product_id = p_product_id
    ) END,
    round(p_lista * (100 - coalesce(p_pct, 0)) / 100.0)::int
  );
$function$;
REVOKE ALL ON FUNCTION public.precio_unitario(uuid, uuid, int, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.precio_unitario(uuid, uuid, int, numeric, text) TO authenticated, service_role;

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

    -- FIFO: these specific pieces cost this much.
    v_costo := public.consumir_capas_fifo(v_product.id, v_qty);

    INSERT INTO public.sale_items
      (sale_id, product_id, qty, unit_price_cents, line_total_cents, costo_total_cents, precio_lista_cents)
    VALUES (v_sale_id, v_product.id, v_qty, v_unit, v_line_total, v_costo, v_product.price_cents);

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_product.id, -v_qty, 'sale', v_sale_id, v_uid);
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

    INSERT INTO public.sale_items (sale_id, product_id, qty, unit_price_cents, line_total_cents, precio_lista_cents)
    VALUES (v_sale_id, v_product.id, v_qty, v_unit, v_line_total, v_product.price_cents);

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_product.id, -v_qty, 'sale', v_sale_id, v_uid);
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
  SELECT sum(public.precio_unitario(v_cust.id, p.id, p.price_cents, v_pct, CASE WHEN p_descuento_pct IS NOT NULL THEN 'manual' ELSE v_origen END)::bigint * (i->>'qty')::int)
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

CREATE OR REPLACE FUNCTION public.credito_orden_web(
  p_orden_id uuid, p_customer_id uuid, p_firma text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_o       public.ordenes_web%ROWTYPE;
  v_cust    public.customers%ROWTYPE;
  v_pct     numeric;
  v_origen  text;
  v_sub     bigint;
  v_total   bigint;
  v_bloqueo text;
  v_sale_id uuid;
  v_drop    boolean;
BEGIN
  SELECT * INTO v_o FROM public.ordenes_web WHERE id = p_orden_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'orden no encontrada'; END IF;
  IF v_o.status <> 'pendiente' OR v_o.metodo IS NOT NULL THEN
    RAISE EXCEPTION 'la orden ya no está pendiente';
  END IF;
  IF p_firma IS NULL OR p_firma !~ '^data:image/png;base64,' OR length(p_firma) > 400000 THEN
    RAISE EXCEPTION 'falta la firma';
  END IF;

  SELECT * INTO v_cust FROM public.customers WHERE id = p_customer_id;
  IF NOT FOUND OR v_cust.is_system OR NOT v_cust.is_active THEN
    RAISE EXCEPTION 'cliente no encontrado';
  END IF;
  IF coalesce(v_cust.forma_pago, '') <> 'credito' THEN
    RAISE EXCEPTION 'este cliente no tiene crédito';
  END IF;

  -- The customer's own price, the same rule the counter uses.
  SELECT d.pct, d.origen INTO v_pct, v_origen FROM public.descuento_de_venta(v_cust.id, NULL) d;
  -- From the list price, so an order already priced for this customer is not
  -- discounted twice.
  UPDATE public.orden_web_items owi
     SET unit_price_cents = public.precio_unitario(v_cust.id, p.id, p.price_cents, v_pct, v_origen)
    FROM public.products p
   WHERE p.id = owi.product_id AND owi.orden_id = p_orden_id;
  SELECT coalesce(sum(unit_price_cents * qty), 0) INTO v_sub
    FROM public.orden_web_items WHERE orden_id = p_orden_id;
  -- Shipping, when there is one, is part of what they owe.
  v_total := v_sub + coalesce(v_o.envio_cents, 0);

  v_bloqueo := public.credito_bloqueo(v_cust.id, v_total);
  IF v_bloqueo IS NOT NULL THEN
    RAISE EXCEPTION 'crédito bloqueado: %', v_bloqueo USING errcode = '23514';
  END IF;

  -- Stock left the shelf when the order reserved it, so no movements here.
  INSERT INTO public.sales (status, payment_method, customer_id, customer_name, sold_by,
                            total_cents, descuento_pct, descuento_origen, canal, note)
  VALUES ('pending', NULL, v_cust.id, v_cust.nombre, 'online', v_total, v_pct, v_origen, 'online',
          'Orden ' || v_o.folio || ' · firmada en la tienda'
            || CASE WHEN coalesce(v_o.envio_cents, 0) > 0
                    THEN ' · incluye envío $' || to_char(v_o.envio_cents / 100.0, 'FM999,990.00')
                    ELSE '' END)
  RETURNING id INTO v_sale_id;

  INSERT INTO public.sale_items (sale_id, product_id, qty, unit_price_cents, line_total_cents, precio_lista_cents)
  SELECT v_sale_id, owi.product_id, owi.qty, owi.unit_price_cents, owi.unit_price_cents * owi.qty, p.price_cents
    FROM public.orden_web_items owi JOIN public.products p ON p.id = owi.product_id
   WHERE owi.orden_id = p_orden_id;

  SELECT EXISTS (
    SELECT 1 FROM public.orden_web_items owi
    JOIN public.products p ON p.id = owi.product_id
    JOIN public.inventories i ON i.id = p.inventory_id AND i.es_dropship
    WHERE owi.orden_id = p_orden_id
  ) INTO v_drop;

  UPDATE public.ordenes_web
     SET status = 'pagada', paid_at = now(), sale_id = v_sale_id, metodo = 'credito',
         customer_id = v_cust.id, firma = p_firma,
         subtotal_cents = v_sub, total_cents = v_total,
         dropship_estado = CASE WHEN v_drop THEN 'por_pedir' ELSE dropship_estado END
   WHERE id = p_orden_id;

  RETURN v_sale_id;
END;
$$;
REVOKE ALL ON FUNCTION public.credito_orden_web(uuid, uuid, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credito_orden_web(uuid, uuid, text) TO service_role;

-- New optional parameter: drop the old signature so calls resolve to one function.
DROP FUNCTION IF EXISTS public.crear_orden_web(jsonb, text, text, text, text, text, text, text, text, integer, text, text);
CREATE OR REPLACE FUNCTION public.crear_orden_web(p_items jsonb, p_nombre text, p_email text, p_telefono text, p_cp text, p_estado text, p_municipio text, p_direccion text, p_referencias text, p_envio_cents integer, p_envio_desc text, p_tipo_entrega text, p_customer_id uuid DEFAULT NULL)
 RETURNS TABLE(orden_id uuid, folio text, subtotal_cents integer, total_cents integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_id       uuid;
  v_folio    text;
  v_item     jsonb;
  v_prod     public.products%ROWTYPE;
  v_drop     boolean;
  v_qty      int;
  v_subtotal int := 0;
  v_recoger  boolean := (p_tipo_entrega = 'recoger');
  v_pct      numeric := 0;
  v_origen   text;
  v_unit     int;
BEGIN
  IF p_tipo_entrega NOT IN ('envio', 'recoger') THEN
    RAISE EXCEPTION 'tipo de entrega inválido';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'carrito vacío';
  END IF;
  IF coalesce(btrim(p_nombre), '') = '' OR coalesce(btrim(p_email), '') = ''
     OR coalesce(btrim(p_telefono), '') = '' THEN
    RAISE EXCEPTION 'faltan datos del cliente';
  END IF;
  IF NOT v_recoger THEN
    IF p_cp !~ '^\d{5}$' THEN RAISE EXCEPTION 'código postal inválido'; END IF;
    IF p_envio_cents IS NULL OR p_envio_cents < 0 THEN RAISE EXCEPTION 'envío inválido'; END IF;
  END IF;

  -- A logged-in customer buys at their price. Only the server passes this, after
  -- checking the session's number belongs to the customer.
  IF p_customer_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.customers
                    WHERE id = p_customer_id AND is_active AND NOT is_system) THEN
      RAISE EXCEPTION 'cliente no encontrado';
    END IF;
    SELECT d.pct, d.origen INTO v_pct, v_origen FROM public.descuento_de_venta(p_customer_id, NULL) d;
  END IF;

  v_folio := 'LD-' || to_char(nextval('public.orden_web_seq'), 'FM000000');

  INSERT INTO public.ordenes_web (
    folio, nombre, email, telefono, cp, estado, municipio, direccion, referencias,
    envio_cents, envio_desc, subtotal_cents, total_cents, tipo_entrega, customer_id
  ) VALUES (
    v_folio, btrim(p_nombre), btrim(p_email), btrim(p_telefono),
    CASE WHEN v_recoger THEN NULL ELSE p_cp END,
    CASE WHEN v_recoger THEN NULL ELSE p_estado END,
    CASE WHEN v_recoger THEN NULL ELSE p_municipio END,
    CASE WHEN v_recoger THEN NULL ELSE p_direccion END,
    NULLIF(btrim(coalesce(p_referencias, '')), ''),
    CASE WHEN v_recoger THEN 0 ELSE p_envio_cents END,
    CASE WHEN v_recoger THEN 'Recoger en tienda' ELSE p_envio_desc END,
    0, 0, p_tipo_entrega, p_customer_id
  ) RETURNING id INTO v_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := (v_item->>'qty')::int;
    IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'cantidad inválida'; END IF;

    SELECT * INTO v_prod FROM public.products
    WHERE id = (v_item->>'product_id')::uuid AND is_active FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'producto no disponible'; END IF;

    SELECT coalesce(i.es_dropship, false) INTO v_drop
    FROM public.inventories i WHERE i.id = v_prod.inventory_id;
    v_drop := coalesce(v_drop, false);

    -- The supplier's shelf is not ours to count: no stock gate, no reserva.
    IF NOT v_drop THEN
      IF v_prod.quantity < v_qty THEN
        RAISE EXCEPTION 'Ya no tenemos suficiente stock de %', v_prod.name
          USING errcode = '23514';
      END IF;
      INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
      VALUES (v_prod.id, -v_qty, 'reserva', v_id, 'online');
    END IF;

    v_unit := CASE WHEN p_customer_id IS NULL THEN v_prod.price_cents
                   ELSE public.precio_unitario(p_customer_id, v_prod.id, v_prod.price_cents, v_pct, v_origen) END;
    INSERT INTO public.orden_web_items (orden_id, product_id, nombre, qty, unit_price_cents)
    VALUES (v_id, v_prod.id, v_prod.name, v_qty, v_unit);

    v_subtotal := v_subtotal + v_unit * v_qty;
  END LOOP;

  UPDATE public.ordenes_web
     SET subtotal_cents = v_subtotal,
         total_cents = v_subtotal + (CASE WHEN v_recoger THEN 0 ELSE p_envio_cents END)
   WHERE id = v_id;

  RETURN QUERY SELECT v_id, v_folio, v_subtotal,
    v_subtotal + (CASE WHEN v_recoger THEN 0 ELSE p_envio_cents END);
END;
$function$;
REVOKE ALL ON FUNCTION public.crear_orden_web(jsonb, text, text, text, text, text, text, text, text, integer, text, text, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crear_orden_web(jsonb, text, text, text, text, text, text, text, text, integer, text, text, uuid) TO service_role;
