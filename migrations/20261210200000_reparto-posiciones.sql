-- Ruli: where the repartidor is, while they carry deliveries. The phone sends
-- a point every ~20 s with the app open (a PWA cannot track in the
-- background), only while it has a sale en camino. Points older than 24 h are
-- deleted on each insert: this is live tracking, not a history.
-- No RLS policies: staff and the customer page read it server-side (service
-- role); the repartidor writes through reparto_posicion().

CREATE TABLE IF NOT EXISTS public.reparto_posiciones (
  id            bigserial PRIMARY KEY,
  repartidor_id text NOT NULL,
  lat           double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng           double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  precision_m   real,
  velocidad_ms  real,
  rumbo         real,
  at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS reparto_posiciones_rep_at_idx ON public.reparto_posiciones (repartidor_id, at DESC);
CREATE INDEX IF NOT EXISTS reparto_posiciones_at_idx ON public.reparto_posiciones (at);

ALTER TABLE public.reparto_posiciones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reparto_posiciones FROM anon, authenticated;

-- Returns false when the caller has nothing en camino: the phone stops sending.
CREATE OR REPLACE FUNCTION public.reparto_posicion(
  p_lat double precision,
  p_lng double precision,
  p_precision real DEFAULT NULL,
  p_velocidad real DEFAULT NULL,
  p_rumbo real DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid text := public.requesting_user_id();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.sales
     WHERE repartidor_id = v_uid AND entregada_at IS NULL AND status <> 'void'
  ) THEN
    RETURN false;
  END IF;
  INSERT INTO public.reparto_posiciones (repartidor_id, lat, lng, precision_m, velocidad_ms, rumbo)
  VALUES (v_uid, p_lat, p_lng, p_precision, p_velocidad, p_rumbo);
  DELETE FROM public.reparto_posiciones WHERE at < now() - interval '24 hours';
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.reparto_posicion(double precision, double precision, real, real, real) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reparto_posicion(double precision, double precision, real, real, real) TO authenticated;
