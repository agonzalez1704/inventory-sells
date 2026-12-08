-- Ruli: every customer gets 1 day of credit unless their ficha says otherwise
-- (a note made Monday is due Tuesday and blocks new notes from Wednesday),
-- and overdue notes block new credit (toggle in Configuración). Liberar hoy
-- and the authorization request keep working as before.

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
           coalesce(s.vence, (s.created_at AT TIME ZONE 'America/Mexico_City')::date + coalesce(c.credito_dias, 1)) AS vence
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

CREATE OR REPLACE FUNCTION public.credito_bloqueo(p_customer_id uuid, p_monto bigint)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  e        record;
  v_vencen boolean;
BEGIN
  SELECT * INTO e FROM public.credito_estado(p_customer_id);
  IF NOT FOUND OR e.liberado_hoy THEN RETURN NULL; END IF;

  IF e.bloqueo_motivo IS NOT NULL THEN
    RETURN 'bloqueado por el admin: ' || e.bloqueo_motivo;
  END IF;

  SELECT coalesce(credito_bloquea_vencidas, false) INTO v_vencen
  FROM public.config_negocio WHERE id = 1;
  IF coalesce(v_vencen, false) AND e.notas_vencidas > 0 THEN
    RETURN format('tiene %s nota%s vencida%s por $%s (la más vieja, hace %s día%s)',
      e.notas_vencidas,
      CASE WHEN e.notas_vencidas = 1 THEN '' ELSE 's' END,
      CASE WHEN e.notas_vencidas = 1 THEN '' ELSE 's' END,
      to_char(e.vencido_cents / 100.0, 'FM999,999,990.00'), e.dias_mas_vieja,
      CASE WHEN e.dias_mas_vieja = 1 THEN '' ELSE 's' END);
  END IF;

  IF e.limite_cents IS NOT NULL AND e.deuda_cents + p_monto > e.limite_cents THEN
    RETURN format('excede su límite: debe $%s y esta nota son $%s (límite $%s)',
      to_char(e.deuda_cents / 100.0, 'FM999,999,990.00'),
      to_char(p_monto / 100.0, 'FM999,999,990.00'),
      to_char(e.limite_cents / 100.0, 'FM999,999,990.00'));
  END IF;
  RETURN NULL;
END;
$function$;

UPDATE public.config_negocio SET credito_bloquea_vencidas = true WHERE id = 1;
