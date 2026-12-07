-- Ruli: how a sale or credit note is delivered, and who picks its pieces.
--
-- Every credit note, and every sale sent a domicilio, goes to the surtidores:
-- the first one to take it owns it; marking it "surtida" (surtidor or the
-- seller) hands it back to the seller who rang it up. A counter sale paid on
-- the spot needs no picking: the seller hands the pieces over.
--
-- Online credit orders arrive with sold_by = 'online': the first seller to take
-- one owns it (and it counts as theirs), then sends it to picking.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS entrega text CHECK (entrega IN ('presencial', 'domicilio')),
  ADD COLUMN IF NOT EXISTS entrega_direccion text,
  ADD COLUMN IF NOT EXISTS entrega_recibe text,
  ADD COLUMN IF NOT EXISTS entrega_ruta text CHECK (entrega_ruta IN ('ruta', 'expres')),
  ADD COLUMN IF NOT EXISTS surtido_estado text CHECK (surtido_estado IN ('por_tomar', 'surtiendo', 'surtida')),
  ADD COLUMN IF NOT EXISTS surtido_desde timestamptz,
  ADD COLUMN IF NOT EXISTS surtidor_id text,
  ADD COLUMN IF NOT EXISTS surtido_tomado_at timestamptz,
  ADD COLUMN IF NOT EXISTS surtida_at timestamptz,
  ADD COLUMN IF NOT EXISTS surtida_por text,
  ADD COLUMN IF NOT EXISTS surtido_avisado_at timestamptz;

CREATE INDEX IF NOT EXISTS sales_surtido_vivo_idx ON public.sales (surtido_desde)
  WHERE surtido_estado IN ('por_tomar', 'surtiendo');

-- Right after ringing it up, the seller says how it leaves the shop. Same guard
-- as venta_pidio: only the seller, only within 15 minutes. Returns whether it
-- went to the surtidores (so the app pushes to them).
CREATE OR REPLACE FUNCTION public.venta_entrega(
  p_sale_id uuid, p_entrega text, p_direccion text, p_recibe text, p_ruta text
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

  v_surtir := v_status = 'pending' OR p_entrega = 'domicilio';

  UPDATE public.sales
     SET entrega = p_entrega,
         entrega_direccion = CASE WHEN p_entrega = 'domicilio' THEN left(btrim(p_direccion), 400) END,
         entrega_recibe = CASE WHEN p_entrega = 'domicilio' THEN nullif(left(btrim(coalesce(p_recibe, '')), 120), '') END,
         entrega_ruta = CASE WHEN p_entrega = 'domicilio' THEN coalesce(p_ruta, 'ruta') END,
         surtido_estado = CASE WHEN v_surtir THEN 'por_tomar' END,
         surtido_desde = CASE WHEN v_surtir THEN now() END
   WHERE id = p_sale_id;
  RETURN v_surtir;
END;
$function$;

-- A surtidor takes it. First one wins; the rest learn who did.
CREATE OR REPLACE FUNCTION public.surtido_tomar(p_sale_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid  text := public.requesting_user_id();
  v_quien text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF NOT public.tiene_permiso('surtir') THEN
    RAISE EXCEPTION 'no tienes permiso para surtir' USING errcode = '42501';
  END IF;
  UPDATE public.sales
     SET surtido_estado = 'surtiendo', surtidor_id = v_uid, surtido_tomado_at = now()
   WHERE id = p_sale_id AND surtido_estado = 'por_tomar' AND status <> 'void';
  IF FOUND THEN RETURN; END IF;

  SELECT coalesce(p.full_name, 'otro surtidor') INTO v_quien
    FROM public.sales s LEFT JOIN public.profiles p ON p.id = s.surtidor_id
   WHERE s.id = p_sale_id AND s.surtido_estado IN ('surtiendo', 'surtida');
  IF FOUND THEN RAISE EXCEPTION 'ya la tomó %', v_quien USING errcode = '23514'; END IF;
  RAISE EXCEPTION 'esta nota ya no está por surtir' USING errcode = '23514';
END;
$function$;

-- The surtidor lets it go: back to everyone, and the 10-minute clock restarts.
CREATE OR REPLACE FUNCTION public.surtido_soltar(p_sale_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid text := public.requesting_user_id();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  UPDATE public.sales
     SET surtido_estado = 'por_tomar', surtidor_id = NULL, surtido_tomado_at = NULL,
         surtido_desde = now(), surtido_avisado_at = NULL
   WHERE id = p_sale_id AND surtido_estado = 'surtiendo' AND surtidor_id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'no la tienes tú' USING errcode = '23514'; END IF;
END;
$function$;

-- Surtida: by whoever holds it, the seller who rang it up, or anyone who may
-- surtir (an encargado covering). Returns the seller, to tell them.
CREATE OR REPLACE FUNCTION public.surtido_marcar(p_sale_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid    text := public.requesting_user_id();
  v_vende  text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  UPDATE public.sales
     SET surtido_estado = 'surtida', surtida_at = now(), surtida_por = v_uid
   WHERE id = p_sale_id AND surtido_estado IN ('por_tomar', 'surtiendo') AND status <> 'void'
     AND (surtidor_id = v_uid OR sold_by = v_uid OR public.tiene_permiso('surtir'))
  RETURNING sold_by INTO v_vende;
  IF NOT FOUND THEN RAISE EXCEPTION 'no puedes marcar esta nota' USING errcode = '23514'; END IF;
  RETURN v_vende;
END;
$function$;

-- An online credit order: the first seller to take it owns it. Delivery comes
-- from the order (envío = a domicilio with its address).
CREATE OR REPLACE FUNCTION public.nota_online_tomar(p_sale_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid   text := public.requesting_user_id();
  v_o     public.ordenes_web%ROWTYPE;
  v_quien text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF NOT public.tiene_permiso('pos_vender') THEN
    RAISE EXCEPTION 'no tienes permiso para vender' USING errcode = '42501';
  END IF;
  SELECT * INTO v_o FROM public.ordenes_web WHERE sale_id = p_sale_id;

  UPDATE public.sales
     SET sold_by = v_uid,
         entrega = CASE WHEN v_o.tipo_entrega = 'envio' THEN 'domicilio' ELSE 'presencial' END,
         entrega_direccion = CASE WHEN v_o.tipo_entrega = 'envio' THEN
           concat_ws(', ', v_o.direccion, v_o.municipio, v_o.estado, v_o.cp)
           || coalesce(' · ' || v_o.referencias, '') END,
         entrega_recibe = CASE WHEN v_o.tipo_entrega = 'envio' THEN v_o.nombre || ' ' || v_o.telefono END,
         entrega_ruta = CASE WHEN v_o.tipo_entrega = 'envio' THEN 'ruta' END
   WHERE id = p_sale_id AND sold_by = 'online' AND status = 'pending';
  IF FOUND THEN RETURN; END IF;

  SELECT coalesce(p.full_name, 'otro vendedor') INTO v_quien
    FROM public.sales s LEFT JOIN public.profiles p ON p.id = s.sold_by
   WHERE s.id = p_sale_id;
  RAISE EXCEPTION 'ya la tomó %', coalesce(v_quien, 'otro vendedor') USING errcode = '23514';
END;
$function$;

-- The seller who owns an online credit order sends it to the surtidores.
CREATE OR REPLACE FUNCTION public.surtido_mandar(p_sale_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid text := public.requesting_user_id();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  UPDATE public.sales
     SET surtido_estado = 'por_tomar', surtido_desde = now(), surtido_avisado_at = NULL
   WHERE id = p_sale_id AND sold_by = v_uid AND status = 'pending' AND surtido_estado IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'no se pudo mandar a surtir' USING errcode = '23514'; END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.venta_entrega(uuid, text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.surtido_tomar(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.surtido_soltar(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.surtido_marcar(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.nota_online_tomar(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.surtido_mandar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.venta_entrega(uuid, text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.surtido_tomar(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.surtido_soltar(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.surtido_marcar(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.nota_online_tomar(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.surtido_mandar(uuid) TO authenticated;
