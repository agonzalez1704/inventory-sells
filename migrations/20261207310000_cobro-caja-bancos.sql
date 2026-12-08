-- Ruli: the seller no longer settles a repartidor's cobro. Cash is confirmed
-- by whoever runs the caja (caja_cuadre) when the money is handed in;
-- transfers and card payments by whoever checks the bank statements
-- (new permiso cobros_bancos, today Carla). The dueño can always do both.
-- The method that counts is the one actually received.

CREATE OR REPLACE FUNCTION public.cobro_puede(p_metodo text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT public.tiene_permiso(CASE WHEN p_metodo = 'efectivo' THEN 'caja_cuadre' ELSE 'cobros_bancos' END);
$function$;
REVOKE ALL ON FUNCTION public.cobro_puede(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cobro_puede(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cobro_confirmar(p_reporte uuid, p_metodo text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid    text := public.requesting_user_id();
  v_r      public.cobro_reportes%ROWTYPE;
  v_metodo text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  SELECT * INTO v_r FROM public.cobro_reportes WHERE id = p_reporte AND estado = 'reportado' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ese cobro ya se resolvió' USING errcode = '23514'; END IF;
  v_metodo := coalesce(p_metodo, v_r.metodo);
  IF v_metodo NOT IN ('efectivo', 'tarjeta', 'transferencia') THEN RAISE EXCEPTION 'forma de pago inválida'; END IF;
  IF NOT public.cobro_puede(v_metodo) THEN
    RAISE EXCEPTION '%', CASE WHEN v_metodo = 'efectivo'
      THEN 'el efectivo lo confirma quien recibe en caja'
      ELSE 'las transferencias y tarjeta las confirma quien revisa el banco' END
      USING errcode = '42501';
  END IF;
  UPDATE public.cobro_reportes
     SET estado = 'confirmado', resuelto_por = v_uid, resuelto_at = now(), metodo_final = v_metodo
   WHERE id = p_reporte;
  PERFORM public.settle_loan(v_r.sale_id, v_metodo);
  RETURN v_r.por;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cobro_rechazar(p_reporte uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid text := public.requesting_user_id();
  v_r   public.cobro_reportes%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  SELECT * INTO v_r FROM public.cobro_reportes WHERE id = p_reporte AND estado = 'reportado' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ese cobro ya se resolvió' USING errcode = '23514'; END IF;
  IF NOT public.cobro_puede(v_r.metodo) THEN
    RAISE EXCEPTION '%', CASE WHEN v_r.metodo = 'efectivo'
      THEN 'el efectivo lo resuelve quien recibe en caja'
      ELSE 'las transferencias y tarjeta las resuelve quien revisa el banco' END
      USING errcode = '42501';
  END IF;
  UPDATE public.cobro_reportes SET estado = 'rechazado', resuelto_por = v_uid, resuelto_at = now() WHERE id = p_reporte;
  RETURN v_r.por;
END;
$function$;

DROP FUNCTION IF EXISTS public.cobro_puede_resolver(uuid);
