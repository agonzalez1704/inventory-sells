-- Ruli: a delivery paid on arrival. The POS registers it as a credit note
-- marked cobro_al_entregar; after delivering, the repartidor marks it paid
-- with the method used (settle_loan, under the repartidor's name). The sale
-- keeps counting for the seller who rang it up.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS cobro_al_entregar boolean NOT NULL DEFAULT false;

-- Same as before plus p_cobra. Dropped and recreated: an overload would make
-- the 5-argument calls of the code already deployed ambiguous; the default
-- keeps them working.
DROP FUNCTION IF EXISTS public.venta_entrega(uuid, text, text, text, text);
CREATE FUNCTION public.venta_entrega(
  p_sale_id uuid, p_entrega text, p_direccion text, p_recibe text, p_ruta text, p_cobra boolean DEFAULT false
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid    text := public.requesting_user_id();
  v_status text;
  v_surtir boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF p_entrega NOT IN ('presencial', 'domicilio') THEN RAISE EXCEPTION 'entrega inválida'; END IF;
  IF p_entrega = 'domicilio' AND coalesce(btrim(p_direccion), '') = '' THEN
    RAISE EXCEPTION 'falta la dirección de envío' USING errcode = '23514';
  END IF;

  SELECT s.status INTO v_status
    FROM public.sales s
   WHERE s.id = p_sale_id AND s.sold_by = v_uid AND s.status <> 'void'
     AND s.created_at > now() - interval '15 minutes'
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'venta no encontrada' USING errcode = '23514'; END IF;
  IF coalesce(p_cobra, false) AND (v_status <> 'pending' OR p_entrega <> 'domicilio') THEN
    RAISE EXCEPTION 'solo un envío a domicilio pendiente de pago se cobra al entregar' USING errcode = '23514';
  END IF;

  v_surtir := v_status = 'pending' OR p_entrega = 'domicilio';

  UPDATE public.sales
     SET entrega = p_entrega,
         entrega_direccion = CASE WHEN p_entrega = 'domicilio' THEN left(btrim(p_direccion), 400) END,
         entrega_recibe = CASE WHEN p_entrega = 'domicilio' THEN nullif(left(btrim(coalesce(p_recibe, '')), 120), '') END,
         entrega_ruta = CASE WHEN p_entrega = 'domicilio' THEN coalesce(p_ruta, 'ruta') END,
         cobro_al_entregar = coalesce(p_cobra, false),
         surtido_estado = CASE WHEN v_surtir THEN 'por_tomar' END,
         surtido_desde = CASE WHEN v_surtir THEN now() END
   WHERE id = p_sale_id;
  RETURN v_surtir;
END;
$function$;

-- Paid on arrival: only after it was delivered, by the repartidor who has it
-- (or the seller). Returns the seller, to tell them.
CREATE OR REPLACE FUNCTION public.entrega_cobrar(p_sale_id uuid, p_metodo text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid   text := public.requesting_user_id();
  v_vende text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF p_metodo NOT IN ('efectivo', 'tarjeta', 'transferencia') THEN RAISE EXCEPTION 'forma de pago inválida'; END IF;
  SELECT sold_by INTO v_vende
    FROM public.sales
   WHERE id = p_sale_id AND cobro_al_entregar AND status = 'pending' AND entregada_at IS NOT NULL
     AND (repartidor_id = v_uid OR sold_by = v_uid)
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no puedes cobrar esta entrega' USING errcode = '23514'; END IF;
  PERFORM public.settle_loan(p_sale_id, p_metodo);
  RETURN v_vende;
END;
$function$;

REVOKE ALL ON FUNCTION public.venta_entrega(uuid, text, text, text, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.entrega_cobrar(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.venta_entrega(uuid, text, text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.entrega_cobrar(uuid, text) TO authenticated;
