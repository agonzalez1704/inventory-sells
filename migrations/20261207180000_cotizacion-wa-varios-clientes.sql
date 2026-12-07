-- A number registered in several customers (freelance mechanics work for
-- several workshops): the agent asks at the close which one the order goes
-- under, and the live quotes move there, repriced with that customer's
-- discount. agregar_a_cotizacion_whatsapp keeps that choice for later items.
CREATE OR REPLACE FUNCTION public.agregar_a_cotizacion_whatsapp(p_telefono text, p_items jsonb)
 RETURNS TABLE(id uuid, folio text, share_token uuid, total_cents integer, creada boolean, inventory_id uuid, almacen text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_item    jsonb;
  v_p       public.products%ROWTYPE;
  v_id      uuid;
  v_qty     int;
  v_unit    int;
  v_norm    text := regexp_replace(coalesce(p_telefono, ''), '\D', '', 'g');
  v_cust_id uuid;
  v_desc    numeric := 0;
  v_q_cust  uuid;
  v_q_desc  numeric;
  v_limpias text[] := '{}';
  v_tocadas uuid[] := '{}';
  v_nuevas  uuid[] := '{}';
  v_mostr   uuid := public.inventario_mostrador();
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'sin productos';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(coalesce(p_telefono, '')));

  IF length(v_norm) >= 10 THEN
    SELECT c.id, c.descuento_pct INTO v_cust_id, v_desc
      FROM public.customer_phones_all pa
      JOIN public.customers c ON c.id = pa.customer_id
     WHERE right(pa.telefono_norm, 10) = right(v_norm, 10)
       AND c.is_active
       AND NOT coalesce(c.is_system, false)
     ORDER BY pa.es_principal DESC
     LIMIT 1;
    v_desc := coalesce(v_desc, 0);
  END IF;
  -- A number in several customers (a freelance mechanic): the customer the
  -- live quote was already put under keeps it, and its discount.
  SELECT q.customer_id, coalesce(c.descuento_pct, 0) INTO v_q_cust, v_q_desc
    FROM public.cotizaciones q
    JOIN public.customers c ON c.id = q.customer_id
   WHERE q.id IN (SELECT public.cotizaciones_wa_vivas(p_telefono))
   LIMIT 1;
  IF v_q_cust IS NOT NULL THEN
    v_cust_id := v_q_cust;
    v_desc := v_q_desc;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := (v_item->>'qty')::int;
    IF v_qty IS NULL OR v_qty <= 0 THEN v_qty := 1; END IF;

    IF coalesce(v_item->>'product_id', '') <> '' THEN
      SELECT * INTO v_p FROM public.products
       WHERE products.id = (v_item->>'product_id')::uuid AND is_active;
    ELSE
      SELECT p.* INTO v_p
        FROM public.products p
        JOIN public.inventories i ON i.id = p.inventory_id
       WHERE p.sku = (v_item->>'sku') AND p.is_active
       ORDER BY i.solo_consulta, (p.quantity > 0) DESC,
                (i.id = v_mostr) DESC, i.created_at
       LIMIT 1;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'producto no encontrado: %', coalesce(v_item->>'product_id', v_item->>'sku');
    END IF;

    -- This almacén's live quote, or a new one.
    v_id := public.cotizacion_wa_viva(p_telefono, v_p.inventory_id);
    IF v_id IS NULL THEN
      INSERT INTO public.cotizaciones
        (folio, vendedor_id, estado, canal, customer_id, notas, created_by, expires_at, inventory_id)
      VALUES
        ('COT-' || to_char(nextval('public.cotizacion_seq'), 'FM000000'), NULL, 'pendiente', 'whatsapp',
         v_cust_id, 'WhatsApp: ' || p_telefono, 'agente_whatsapp', now() + interval '7 days',
         v_p.inventory_id)
      RETURNING cotizaciones.id INTO v_id;
      v_nuevas := v_nuevas || v_id;
    ELSIF v_cust_id IS NOT NULL THEN
      UPDATE public.cotizaciones SET customer_id = v_cust_id
       WHERE cotizaciones.id = v_id AND customer_id IS NULL;
    END IF;
    IF NOT (v_id = ANY (v_tocadas)) THEN v_tocadas := v_tocadas || v_id; END IF;

    IF v_item->>'entrega' IN ('ruta', 'expres') THEN
      UPDATE public.cotizaciones c
         SET entrega = v_item->>'entrega',
             entrega_fecha = nullif(v_item->>'fecha', '')::date,
             pedir_antes = nullif(v_item->>'corte', '')::timestamptz,
             cargo_expres_cents = CASE WHEN v_item->>'entrega' = 'expres'
               THEN (SELECT i.expres_costo_cents FROM public.inventories i WHERE i.id = v_p.inventory_id)
               ELSE 0 END
       WHERE c.id = v_id;
    END IF;

    IF NOT (v_p.sku = ANY (v_limpias)) THEN
      DELETE FROM public.cotizacion_items ci
       WHERE ci.sku = v_p.sku
         AND ci.cotizacion_id IN (SELECT public.cotizaciones_wa_vivas(p_telefono));
      v_limpias := v_limpias || v_p.sku;
    END IF;

    v_unit := CASE
      WHEN v_desc > 0 THEN round(v_p.price_cents * (100 - v_desc) / 100.0)::int
      ELSE v_p.price_cents
    END;
    INSERT INTO public.cotizacion_items
      (cotizacion_id, product_id, nombre, sku, qty, unit_price_cents, cost_cents, line_total_cents)
    VALUES (v_id, v_p.id, v_p.name, v_p.sku, v_qty, v_unit, v_p.cost_cents, v_unit * v_qty);
  END LOOP;

  -- Every live quote: a SKU moved out of one leaves its total to redo.
  RETURN QUERY
    SELECT c.id, c.folio, c.share_token, public.recalcular_cotizacion(c.id),
           c.id = ANY (v_nuevas), coalesce(c.inventory_id, v_mostr), i.name
      FROM public.cotizaciones c
      LEFT JOIN public.inventories i ON i.id = coalesce(c.inventory_id, v_mostr)
     WHERE c.id IN (SELECT public.cotizaciones_wa_vivas(p_telefono))
     ORDER BY (coalesce(c.inventory_id, v_mostr) = v_mostr) DESC, c.created_at;
END;
$function$;

CREATE OR REPLACE FUNCTION public.asignar_cliente_cotizacion_whatsapp(p_telefono text, p_customer_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_desc numeric;
  v_id   uuid;
  v_diez text := right(regexp_replace(coalesce(p_telefono, ''), '\D', '', 'g'), 10);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(coalesce(p_telefono, '')));
  -- Only a customer that has this number: the model can't move the order to anyone else.
  SELECT coalesce(c.descuento_pct, 0) INTO v_desc
    FROM public.customers c
   WHERE c.id = p_customer_id AND c.is_active AND NOT coalesce(c.is_system, false)
     AND length(v_diez) = 10
     AND EXISTS (SELECT 1 FROM public.customer_phones_all pa
                  WHERE pa.customer_id = c.id AND right(pa.telefono_norm, 10) = v_diez);
  IF NOT FOUND THEN RAISE EXCEPTION 'ese cliente no tiene este número'; END IF;

  FOR v_id IN SELECT public.cotizaciones_wa_vivas(p_telefono) LOOP
    UPDATE public.cotizaciones SET customer_id = p_customer_id WHERE id = v_id;
    UPDATE public.cotizacion_items ci
       SET unit_price_cents = u.unit, line_total_cents = u.unit * ci.qty
      FROM (SELECT p.id,
                   CASE WHEN v_desc > 0 THEN round(p.price_cents * (100 - v_desc) / 100.0)::int
                        ELSE p.price_cents END AS unit
              FROM public.products p
              JOIN public.cotizacion_items x ON x.product_id = p.id AND x.cotizacion_id = v_id) u
     WHERE ci.cotizacion_id = v_id AND ci.product_id = u.id;
    PERFORM public.recalcular_cotizacion(v_id);
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.asignar_cliente_cotizacion_whatsapp(text, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.asignar_cliente_cotizacion_whatsapp(text, uuid) TO service_role;
