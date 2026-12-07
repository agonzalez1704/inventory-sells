-- A customer's phones edited as one list (a workshop: the owner plus each
-- mechanic who writes on WhatsApp). The principal stays in customers.telefono,
-- now with its own label; the rest stay in customer_phones.
--
-- Freelance mechanics work for several workshops, so an extra number may
-- repeat across customers. A principal still belongs to one customer only
-- (customers_telefono_norm_uidx stays).
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS telefono_etiqueta text;

DROP TRIGGER IF EXISTS customer_phones_collision ON public.customer_phones;
DROP TRIGGER IF EXISTS customers_phone_collision ON public.customers;
DROP FUNCTION IF EXISTS public.customer_phones_check_collision();
DROP FUNCTION IF EXISTS public.customers_check_phone_collision();
DROP INDEX IF EXISTS public.customer_phones_norm_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS customer_phones_cliente_norm_uidx
  ON public.customer_phones (customer_id, regexp_replace(telefono, '\D', '', 'g'));

-- Other customers that have this number (last 10 digits, so +52 1 … matches).
CREATE OR REPLACE FUNCTION public.clientes_con_telefono(p_telefono text, p_excepto uuid DEFAULT NULL)
RETURNS TABLE(numero integer, nombre text, es_principal boolean)
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
  SELECT c.numero, c.nombre, cp.es_principal
    FROM public.customer_phones_all cp
    JOIN public.customers c ON c.id = cp.customer_id
   WHERE length(regexp_replace(p_telefono, '\D', '', 'g')) >= 10
     AND right(cp.telefono_norm, 10) = right(regexp_replace(p_telefono, '\D', '', 'g'), 10)
     AND c.id IS DISTINCT FROM p_excepto
     AND c.is_active AND NOT c.is_system
   ORDER BY cp.es_principal DESC, c.numero
   LIMIT 5;
$$;

-- p_telefonos: [{telefono, etiqueta}], the principal first. Replaces the
-- customer's whole list in one transaction. Runs as the caller (RLS applies).
CREATE OR REPLACE FUNCTION public.guardar_telefonos_cliente(p_customer_id uuid, p_telefonos jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  t        jsonb;
  v_tel    text;
  v_vistos text[] := '{}';
  v_diez   text;
BEGIN
  IF public.requesting_user_id() IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF p_telefonos IS NULL OR jsonb_typeof(p_telefonos) <> 'array' OR jsonb_array_length(p_telefonos) = 0 THEN
    RAISE EXCEPTION 'el cliente necesita al menos un teléfono' USING errcode = '23514';
  END IF;

  FOR t IN SELECT * FROM jsonb_array_elements(p_telefonos) LOOP
    v_tel := btrim(t->>'telefono');
    IF length(regexp_replace(coalesce(v_tel, ''), '\D', '', 'g')) NOT BETWEEN 10 AND 15 THEN
      RAISE EXCEPTION 'teléfono inválido: % (de 10 a 15 dígitos)', v_tel USING errcode = '23514';
    END IF;
    v_diez := right(regexp_replace(v_tel, '\D', '', 'g'), 10);
    IF v_diez = ANY (v_vistos) THEN
      RAISE EXCEPTION 'el % está repetido', v_tel USING errcode = '23514';
    END IF;
    v_vistos := v_vistos || v_diez;
  END LOOP;

  UPDATE public.customers
     SET telefono = btrim(p_telefonos->0->>'telefono'),
         telefono_etiqueta = nullif(btrim(p_telefonos->0->>'etiqueta'), '')
   WHERE id = p_customer_id AND NOT is_system;
  IF NOT FOUND THEN RAISE EXCEPTION 'cliente no encontrado' USING errcode = '23514'; END IF;

  DELETE FROM public.customer_phones WHERE customer_id = p_customer_id;
  INSERT INTO public.customer_phones (customer_id, telefono, etiqueta, created_by)
  SELECT p_customer_id, btrim(e->>'telefono'), nullif(btrim(e->>'etiqueta'), ''), public.requesting_user_id()
    FROM jsonb_array_elements(p_telefonos) WITH ORDINALITY AS x(e, n)
   WHERE n > 1;
END;
$$;

REVOKE ALL ON FUNCTION public.clientes_con_telefono(text, uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.guardar_telefonos_cliente(uuid, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.clientes_con_telefono(text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.guardar_telefonos_cliente(uuid, jsonb) TO authenticated;
