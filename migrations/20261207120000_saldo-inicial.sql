-- A customer can arrive already owing money (the shop's paper notebook): the
-- debt is registered as a credit note with no items, flagged saldo_inicial,
-- dated when the debt began and with its own due date. It lives with the other
-- notes (Fiados, abonos, credito_estado, blocking), but it was never a sale in
-- this system, so sales reports leave it out even after it is paid.
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS saldo_inicial boolean NOT NULL DEFAULT false;
-- Explicit due date; when null the note is due created_at + customer's credito_dias.
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS vence date;

CREATE OR REPLACE FUNCTION public.registrar_saldo_inicial(
  p_customer_id uuid,
  p_monto_cents integer,
  p_fecha date,
  p_vence date,
  p_nota text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid  text := public.requesting_user_id();
  v_cust public.customers%ROWTYPE;
  v_id   uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF p_monto_cents IS NULL OR p_monto_cents <= 0 THEN
    RAISE EXCEPTION 'el saldo inicial debe ser mayor a cero' USING errcode = '23514';
  END IF;
  IF p_fecha IS NULL OR p_fecha > (now() AT TIME ZONE 'America/Mexico_City')::date THEN
    RAISE EXCEPTION 'la fecha de la deuda no puede ser futura' USING errcode = '23514';
  END IF;
  IF p_vence IS NOT NULL AND p_vence < p_fecha THEN
    RAISE EXCEPTION 'el vencimiento no puede ser antes de la fecha de la deuda' USING errcode = '23514';
  END IF;

  SELECT * INTO v_cust FROM public.customers WHERE id = p_customer_id;
  IF NOT FOUND OR v_cust.is_system OR NOT v_cust.is_active THEN
    RAISE EXCEPTION 'cliente no encontrado' USING errcode = '23514';
  END IF;

  -- Noon Mexico City, so the date reads the same in every report.
  INSERT INTO public.sales (status, payment_method, note, customer_id, customer_name, sold_by,
                            total_cents, saldo_inicial, vence, created_at)
  VALUES ('pending', NULL,
          'Saldo inicial' || coalesce(' · vence ' || to_char(p_vence, 'DD/MM/YYYY'), '')
            || coalesce(' · ' || nullif(btrim(p_nota), ''), ''),
          v_cust.id, v_cust.nombre, v_uid, p_monto_cents, true, p_vence,
          (p_fecha + time '12:00') AT TIME ZONE 'America/Mexico_City')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_saldo_inicial(uuid, integer, date, date, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.registrar_saldo_inicial(uuid, integer, date, date, text) TO authenticated;

-- Due date: the note's own, else created + plazo.
CREATE OR REPLACE FUNCTION public.credito_estado(p_customer_id uuid)
 RETURNS TABLE(deuda_cents bigint, vencido_cents bigint, notas_vencidas integer, dias_mas_vieja integer, liberado_hoy boolean, bloqueo_motivo text, limite_cents bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  WITH c AS (SELECT * FROM public.customers WHERE id = p_customer_id),
  hoy AS (SELECT (now() AT TIME ZONE 'America/Mexico_City')::date AS d),
  notas AS (
    SELECT s.total_cents - coalesce((
             SELECT sum(sp.monto_cents) FROM public.sale_pagos sp WHERE sp.sale_id = s.id
           ), 0) AS saldo,
           coalesce(s.vence, (s.created_at AT TIME ZONE 'America/Mexico_City')::date + c.credito_dias) AS vence
    FROM public.sales s JOIN c ON s.customer_id = c.id
    WHERE s.status = 'pending' AND s.importe_cents IS NULL
  )
  SELECT
    coalesce(sum(n.saldo), 0)::bigint,
    coalesce(sum(n.saldo) FILTER (WHERE n.vence < hoy.d AND n.saldo > 0), 0)::bigint,
    (count(n.saldo) FILTER (WHERE n.vence < hoy.d AND n.saldo > 0))::int,
    coalesce(max(hoy.d - n.vence) FILTER (WHERE n.vence < hoy.d AND n.saldo > 0), 0)::int,
    coalesce(c.credito_liberado_hasta >= hoy.d, false),
    c.bloqueo_motivo,
    c.credito_limite_cents
  FROM c CROSS JOIN hoy LEFT JOIN notas n ON true
  GROUP BY c.credito_liberado_hasta, c.bloqueo_motivo, c.credito_limite_cents, hoy.d;
$function$;

-- "Comprado" counts purchases made here, not old debt that was paid.
CREATE OR REPLACE FUNCTION public.resumen_cliente(p_customer_id uuid)
 RETURNS TABLE(comprado_cents bigint, compras integer, ultima_compra timestamp with time zone, deuda_cents bigint, notas_pendientes integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT
    coalesce(sum(s.total_cents) FILTER (WHERE s.status = 'completed' AND NOT s.saldo_inicial), 0),
    count(*) FILTER (WHERE s.status = 'completed' AND NOT s.saldo_inicial)::integer,
    max(s.created_at) FILTER (WHERE s.status = 'completed' AND NOT s.saldo_inicial),
    coalesce(sum(
      s.total_cents - coalesce((
        SELECT sum(sp.monto_cents) FROM public.sale_pagos sp WHERE sp.sale_id = s.id
      ), 0)
    ) FILTER (WHERE s.status = 'pending'), 0),
    count(*) FILTER (WHERE s.status = 'pending')::integer
  FROM public.sales s
  WHERE s.customer_id = p_customer_id;
$function$;
