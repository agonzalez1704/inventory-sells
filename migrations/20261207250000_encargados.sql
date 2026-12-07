-- Ruli: which of a customer's numbers are "encargados". Only those see the
-- account in the store (debt, statement, purchase history). The rest can still
-- order to the workshop's account without seeing amounts.
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS telefono_encargado boolean NOT NULL DEFAULT true;
ALTER TABLE public.customer_phones ADD COLUMN IF NOT EXISTS encargado boolean NOT NULL DEFAULT false;

-- Same view, one more column at the end.
CREATE OR REPLACE VIEW public.customer_phones_all AS
 SELECT c.id AS customer_id,
    c.telefono,
    regexp_replace(c.telefono, '\D'::text, ''::text, 'g'::text) AS telefono_norm,
    'principal'::text AS etiqueta,
    true AS es_principal,
    c.telefono_encargado AS encargado
   FROM public.customers c
UNION ALL
 SELECT p.customer_id,
    p.telefono,
    regexp_replace(p.telefono, '\D'::text, ''::text, 'g'::text) AS telefono_norm,
    p.etiqueta,
    false AS es_principal,
    p.encargado
   FROM public.customer_phones p;

-- The view runs as its owner, so row level security on customers does not
-- apply to it: the anon role could list every customer's phone numbers.
-- Nothing reads it as anon (the store and the agent use the service role).
REVOKE ALL ON public.customer_phones_all FROM anon;

-- p_telefonos: [{telefono, etiqueta, encargado}], the principal first. Without
-- "encargado" the principal is one and the extras are not, which is also what
-- a browser still running the previous version sends.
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
  v_enc    int := 0;
  v_n      int := 0;
BEGIN
  IF public.requesting_user_id() IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF p_telefonos IS NULL OR jsonb_typeof(p_telefonos) <> 'array' OR jsonb_array_length(p_telefonos) = 0 THEN
    RAISE EXCEPTION 'el cliente necesita al menos un teléfono' USING errcode = '23514';
  END IF;

  FOR t IN SELECT * FROM jsonb_array_elements(p_telefonos) LOOP
    v_n := v_n + 1;
    v_tel := btrim(t->>'telefono');
    IF length(regexp_replace(coalesce(v_tel, ''), '\D', '', 'g')) NOT BETWEEN 10 AND 15 THEN
      RAISE EXCEPTION 'teléfono inválido: % (de 10 a 15 dígitos)', v_tel USING errcode = '23514';
    END IF;
    v_diez := right(regexp_replace(v_tel, '\D', '', 'g'), 10);
    IF v_diez = ANY (v_vistos) THEN
      RAISE EXCEPTION 'el % está repetido', v_tel USING errcode = '23514';
    END IF;
    v_vistos := v_vistos || v_diez;
    IF coalesce((t->>'encargado')::boolean, v_n = 1) THEN v_enc := v_enc + 1; END IF;
  END LOOP;
  -- Someone has to be able to see the account.
  IF v_enc = 0 THEN
    RAISE EXCEPTION 'marca al menos un número como encargado' USING errcode = '23514';
  END IF;

  UPDATE public.customers
     SET telefono = btrim(p_telefonos->0->>'telefono'),
         telefono_etiqueta = nullif(btrim(p_telefonos->0->>'etiqueta'), ''),
         telefono_encargado = coalesce((p_telefonos->0->>'encargado')::boolean, true)
   WHERE id = p_customer_id AND NOT is_system;
  IF NOT FOUND THEN RAISE EXCEPTION 'cliente no encontrado' USING errcode = '23514'; END IF;

  DELETE FROM public.customer_phones WHERE customer_id = p_customer_id;
  INSERT INTO public.customer_phones (customer_id, telefono, etiqueta, encargado, created_by)
  SELECT p_customer_id, btrim(e->>'telefono'), nullif(btrim(e->>'etiqueta'), ''),
         coalesce((e->>'encargado')::boolean, false), public.requesting_user_id()
    FROM jsonb_array_elements(p_telefonos) WITH ORDINALITY AS x(e, n)
   WHERE n > 1;
END;
$$;
