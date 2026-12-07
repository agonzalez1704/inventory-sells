-- POS (Ruli): a sale or credit note is made out to one number of the customer
-- (the mechanic who asked), not to the workshop in general. The debt still
-- belongs to the customer; these two columns only say who ordered.
--
-- Snapshot text, not a foreign key: guardar_telefonos_cliente rewrites the
-- customer's phone rows on every save, and a ticket must keep saying who
-- ordered after that person's number is edited or removed.
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS pidio_nombre text,
  ADD COLUMN IF NOT EXISTS pidio_telefono text;

-- Called by the till right after register_sale / register_loan. The name comes
-- from the customer's own phone list, never from the browser. customer_name is
-- left alone on purpose: auditar_caja logs every change to it as an edit.
CREATE OR REPLACE FUNCTION public.venta_pidio(p_sale_id uuid, p_telefono text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid    text := public.requesting_user_id();
  v_cust   uuid;
  v_tel    text;
  v_nombre text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;

  -- Only the seller, only on the sale they just rang up.
  SELECT s.customer_id INTO v_cust
    FROM public.sales s
   WHERE s.id = p_sale_id AND s.sold_by = v_uid
     AND s.created_at > now() - interval '15 minutes'
     FOR UPDATE;
  IF NOT FOUND OR v_cust IS NULL THEN
    RAISE EXCEPTION 'venta no encontrada' USING errcode = '23514';
  END IF;

  SELECT cp.telefono,
         CASE WHEN cp.es_principal THEN c.telefono_etiqueta ELSE cp.etiqueta END
    INTO v_tel, v_nombre
    FROM public.customer_phones_all cp
    JOIN public.customers c ON c.id = cp.customer_id
   WHERE cp.customer_id = v_cust AND NOT c.is_system
     AND length(regexp_replace(p_telefono, '\D', '', 'g')) >= 10
     AND right(cp.telefono_norm, 10) = right(regexp_replace(p_telefono, '\D', '', 'g'), 10)
   ORDER BY cp.es_principal DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ese número no es de este cliente' USING errcode = '23514';
  END IF;

  UPDATE public.sales
     SET pidio_telefono = v_tel, pidio_nombre = nullif(btrim(v_nombre), '')
   WHERE id = p_sale_id;
END;
$$;

REVOKE ALL ON FUNCTION public.venta_pidio(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.venta_pidio(uuid, text) TO authenticated;
