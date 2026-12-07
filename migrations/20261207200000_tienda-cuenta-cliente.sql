-- Customer accounts in the online store (Ruli).
--
-- * Login by WhatsApp, reversed: the store shows a 6-digit code and the
--   customer sends it to our number from their own WhatsApp. The webhook marks
--   the login verified when the sender's number matches the one typed. No
--   template needed, so it works without Meta billing.
-- * tienda_sesiones holds the sha-256 of the browser's session token; the
--   cookie carries the token. Both tables are service-role only.
-- * credito_orden_web turns a reserved web order into a credit note for one of
--   the customers that number belongs to, with that customer's discount, and
--   keeps the signature.

CREATE TABLE IF NOT EXISTS public.tienda_logins (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telefono      text NOT NULL,          -- last 10 digits
  codigo        text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  verificado_at timestamptz,
  usado_at      timestamptz
);
CREATE INDEX IF NOT EXISTS tienda_logins_codigo_idx
  ON public.tienda_logins (codigo) WHERE verificado_at IS NULL;
ALTER TABLE public.tienda_logins ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.tienda_sesiones (
  token_hash text PRIMARY KEY,
  telefono   text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expira     timestamptz NOT NULL
);
ALTER TABLE public.tienda_sesiones ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.tienda_logins, public.tienda_sesiones FROM anon, authenticated;

ALTER TABLE public.ordenes_web
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customers(id),
  ADD COLUMN IF NOT EXISTS firma text;   -- PNG data URL of the signature

ALTER TABLE public.ordenes_web DROP CONSTRAINT IF EXISTS ordenes_web_metodo_check;
ALTER TABLE public.ordenes_web ADD CONSTRAINT ordenes_web_metodo_check CHECK (metodo = ANY (ARRAY[
  'card', 'oxxo', 'spei', 'aplazo', 'transferencia', 'sucursal', 'efectivo', 'tarjeta', 'credito']));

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
  UPDATE public.orden_web_items
     SET unit_price_cents = round(unit_price_cents * (100 - v_pct) / 100.0)::int
   WHERE orden_id = p_orden_id;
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
