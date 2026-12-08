-- Ruli: the repartidor may come back with cash, so their "cobré" no longer
-- closes the note. It is a report (who, method, amount, when); the note stays
-- pending until its seller, an encargado or the dueño confirms the money
-- arrived — or says it didn't. Every report and its outcome is kept.

CREATE TABLE IF NOT EXISTS public.cobro_reportes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id      uuid NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  por          text NOT NULL,
  metodo       text NOT NULL CHECK (metodo IN ('efectivo', 'tarjeta', 'transferencia')),
  monto_cents  integer NOT NULL,
  estado       text NOT NULL DEFAULT 'reportado' CHECK (estado IN ('reportado', 'confirmado', 'rechazado')),
  resuelto_por text,
  resuelto_at  timestamptz,
  metodo_final text,
  avisado_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- One open report per note.
CREATE UNIQUE INDEX IF NOT EXISTS cobro_reportes_abierto_key ON public.cobro_reportes (sale_id) WHERE estado = 'reportado';
ALTER TABLE public.cobro_reportes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "authenticated read cobro_reportes" ON public.cobro_reportes;
CREATE POLICY "authenticated read cobro_reportes" ON public.cobro_reportes
  FOR SELECT TO authenticated USING (public.requesting_user_id() IS NOT NULL);
REVOKE ALL ON public.cobro_reportes FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.cobro_reportes FROM authenticated;

-- Same signature as before (deployed code calls it); now it only reports.
CREATE OR REPLACE FUNCTION public.entrega_cobrar(p_sale_id uuid, p_metodo text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid   text := public.requesting_user_id();
  v_s     public.sales%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF p_metodo NOT IN ('efectivo', 'tarjeta', 'transferencia') THEN RAISE EXCEPTION 'forma de pago inválida'; END IF;
  SELECT * INTO v_s
    FROM public.sales
   WHERE id = p_sale_id AND cobro_al_entregar AND status = 'pending' AND entregada_at IS NOT NULL
     AND (repartidor_id = v_uid OR sold_by = v_uid)
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no puedes cobrar esta entrega' USING errcode = '23514'; END IF;
  IF EXISTS (SELECT 1 FROM public.cobro_reportes WHERE sale_id = p_sale_id AND estado = 'reportado') THEN
    RAISE EXCEPTION 'ya se reportó el cobro; falta que lo confirmen' USING errcode = '23514';
  END IF;
  INSERT INTO public.cobro_reportes (sale_id, por, metodo, monto_cents)
  VALUES (p_sale_id, v_uid, p_metodo, v_s.total_cents - public.fiado_pagado(p_sale_id));
  RETURN v_s.sold_by;
END;
$function$;

-- Who may settle a reported cobro: the note's seller, or credito_autorizar
-- (encargado; the dueño through admin_total).
CREATE OR REPLACE FUNCTION public.cobro_puede_resolver(p_sale_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT public.tiene_permiso('credito_autorizar')
      OR EXISTS (SELECT 1 FROM public.sales WHERE id = p_sale_id AND sold_by = public.requesting_user_id());
$function$;
REVOKE ALL ON FUNCTION public.cobro_puede_resolver(uuid) FROM PUBLIC, anon, authenticated;

-- The money arrived: the note closes with the reported method, or the one
-- that actually came (cash reported, transfer received).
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
  IF NOT public.cobro_puede_resolver(v_r.sale_id) THEN
    RAISE EXCEPTION 'solo el vendedor de la nota, un encargado o el dueño confirman el cobro' USING errcode = '42501';
  END IF;
  v_metodo := coalesce(p_metodo, v_r.metodo);
  IF v_metodo NOT IN ('efectivo', 'tarjeta', 'transferencia') THEN RAISE EXCEPTION 'forma de pago inválida'; END IF;
  UPDATE public.cobro_reportes
     SET estado = 'confirmado', resuelto_por = v_uid, resuelto_at = now(), metodo_final = v_metodo
   WHERE id = p_reporte;
  PERFORM public.settle_loan(v_r.sale_id, v_metodo);
  RETURN v_r.por;
END;
$function$;

-- The money didn't arrive: the report is closed as rejected, the note stays
-- pending and the repartidor can report again. Returns the repartidor.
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
  IF NOT public.cobro_puede_resolver(v_r.sale_id) THEN
    RAISE EXCEPTION 'solo el vendedor de la nota, un encargado o el dueño resuelven el cobro' USING errcode = '42501';
  END IF;
  UPDATE public.cobro_reportes SET estado = 'rechazado', resuelto_por = v_uid, resuelto_at = now() WHERE id = p_reporte;
  RETURN v_r.por;
END;
$function$;

REVOKE ALL ON FUNCTION public.entrega_cobrar(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cobro_confirmar(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cobro_rechazar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.entrega_cobrar(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cobro_confirmar(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cobro_rechazar(uuid) TO authenticated;
