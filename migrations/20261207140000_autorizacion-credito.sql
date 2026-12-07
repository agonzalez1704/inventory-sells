-- Credit authorization and debt audit trail.
--
-- * New permission credito_autorizar (dueños via admin_total, encargados
--   explicitly): authorize a note over the limit, release credit for today,
--   change limits, and register or edit a customer's initial debt.
-- * A seller whose credit note is blocked asks for an authorization; the
--   approvers accept or reject it; register_loan accepts the note once with
--   the accepted authorization (same customer, seller and total).
-- * Sellers can't change what a customer owes: a pending note's total, a
--   saldo inicial, a customer's limit or plazo.
-- * credito_movimientos records every debt movement and who made it.

INSERT INTO public.role_permissions (role_id, permiso)
SELECT id, 'credito_autorizar' FROM public.roles WHERE slug = 'encargado'
ON CONFLICT DO NOTHING;

-- ── Audit log ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.credito_movimientos (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL REFERENCES public.customers(id),
  sale_id         uuid,
  autorizacion_id uuid,
  tipo            text NOT NULL,
  monto_antes     bigint,
  monto_despues   bigint,
  detalle         text,
  quien           text,          -- Clerk user id; null = system
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS credito_movimientos_cliente_idx
  ON public.credito_movimientos (customer_id, created_at DESC);
-- Read through historial_credito(); written only by triggers and RPCs.
ALTER TABLE public.credito_movimientos ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.credito_log(
  p_customer_id uuid, p_sale_id uuid, p_autorizacion_id uuid, p_tipo text,
  p_antes bigint, p_despues bigint, p_detalle text
) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
  INSERT INTO public.credito_movimientos
    (customer_id, sale_id, autorizacion_id, tipo, monto_antes, monto_despues, detalle, quien)
  VALUES (p_customer_id, p_sale_id, p_autorizacion_id, p_tipo, p_antes, p_despues,
          p_detalle, public.requesting_user_id());
$$;
REVOKE ALL ON FUNCTION public.credito_log(uuid, uuid, uuid, text, bigint, bigint, text) FROM public, anon, authenticated;

-- ── Authorizations ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.autorizaciones_credito (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES public.customers(id),
  vendedor_id   text NOT NULL,
  items         jsonb NOT NULL,
  descuento_pct numeric,
  monto_cents   bigint NOT NULL,
  deuda_cents   bigint,
  limite_cents  bigint,
  motivo        text,
  estado        text NOT NULL DEFAULT 'pendiente'
                CHECK (estado IN ('pendiente', 'aceptada', 'rechazada', 'usada', 'cancelada')),
  resuelta_por  text,
  resuelta_at   timestamptz,
  sale_id       uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS autorizaciones_credito_pendientes_idx
  ON public.autorizaciones_credito (created_at DESC) WHERE estado = 'pendiente';
ALTER TABLE public.autorizaciones_credito ENABLE ROW LEVEL SECURITY;

-- The seller asks. Null when the note isn't blocked (nothing to authorize).
CREATE OR REPLACE FUNCTION public.solicitar_autorizacion_credito(
  p_customer_id uuid, p_items jsonb, p_descuento_pct numeric DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_uid    text := public.requesting_user_id();
  v_cust   public.customers%ROWTYPE;
  v_pct    numeric;
  v_monto  bigint;
  v_motivo text;
  e        record;
  v_id     uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'no items';
  END IF;
  SELECT * INTO v_cust FROM public.customers WHERE id = p_customer_id;
  IF NOT FOUND OR v_cust.is_system OR NOT v_cust.is_active THEN
    RAISE EXCEPTION 'cliente no encontrado' USING errcode = '23514';
  END IF;

  -- Same total register_loan will compute.
  SELECT d.pct INTO v_pct FROM public.descuento_de_venta(v_cust.id, p_descuento_pct) d;
  SELECT sum(round(p.price_cents * (100 - v_pct) / 100.0)::bigint * (i->>'qty')::int)
    INTO v_monto
    FROM jsonb_array_elements(p_items) i
    JOIN public.products p ON p.id = (i->>'product_id')::uuid;
  IF v_monto IS NULL THEN RAISE EXCEPTION 'productos no encontrados'; END IF;

  v_motivo := public.credito_bloqueo(v_cust.id, v_monto);
  IF v_motivo IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO e FROM public.credito_estado(v_cust.id);

  -- One open request per seller and customer: a new cart replaces the old one.
  UPDATE public.autorizaciones_credito SET estado = 'cancelada'
   WHERE vendedor_id = v_uid AND customer_id = v_cust.id AND estado = 'pendiente';

  INSERT INTO public.autorizaciones_credito
    (customer_id, vendedor_id, items, descuento_pct, monto_cents, deuda_cents, limite_cents, motivo)
  VALUES (v_cust.id, v_uid, p_items, p_descuento_pct, v_monto, e.deuda_cents, e.limite_cents, v_motivo)
  RETURNING id INTO v_id;

  PERFORM public.credito_log(v_cust.id, NULL, v_id, 'autorizacion_solicitada',
    e.deuda_cents, e.deuda_cents + v_monto, v_motivo);
  RETURN v_id;
END;
$$;

-- Dueño or encargado decides; the first answer wins. Returns the seller.
CREATE OR REPLACE FUNCTION public.resolver_autorizacion_credito(p_id uuid, p_aceptar boolean)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  a public.autorizaciones_credito%ROWTYPE;
BEGIN
  IF NOT public.tiene_permiso('credito_autorizar') THEN
    RAISE EXCEPTION 'solo dueños y encargados autorizan crédito' USING errcode = '42501';
  END IF;
  SELECT * INTO a FROM public.autorizaciones_credito WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'solicitud no encontrada'; END IF;
  IF a.estado <> 'pendiente' THEN
    RAISE EXCEPTION 'esta solicitud ya no está pendiente (%)', a.estado USING errcode = '23514';
  END IF;

  UPDATE public.autorizaciones_credito
     SET estado = CASE WHEN p_aceptar THEN 'aceptada' ELSE 'rechazada' END,
         resuelta_por = public.requesting_user_id(), resuelta_at = now()
   WHERE id = p_id;
  PERFORM public.credito_log(a.customer_id, NULL, a.id,
    CASE WHEN p_aceptar THEN 'autorizacion_aceptada' ELSE 'autorizacion_rechazada' END,
    a.deuda_cents, a.deuda_cents + a.monto_cents, a.motivo);
  RETURN a.vendedor_id;
END;
$$;

-- The seller gives up (paid cash, changed the cart, closed the dialog).
CREATE OR REPLACE FUNCTION public.cancelar_autorizacion_credito(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  a public.autorizaciones_credito%ROWTYPE;
BEGIN
  UPDATE public.autorizaciones_credito SET estado = 'cancelada'
   WHERE id = p_id AND vendedor_id = public.requesting_user_id() AND estado IN ('pendiente', 'aceptada')
  RETURNING * INTO a;
  IF FOUND THEN
    PERFORM public.credito_log(a.customer_id, NULL, a.id, 'autorizacion_cancelada',
      NULL, NULL, 'la canceló quien la pidió');
  END IF;
END;
$$;

-- What the waiting seller polls.
CREATE OR REPLACE FUNCTION public.autorizacion_credito_estado(p_id uuid)
RETURNS TABLE(estado text, resuelta_por text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
  SELECT a.estado, pr.full_name
    FROM public.autorizaciones_credito a
    LEFT JOIN public.profiles pr ON pr.id = a.resuelta_por
   WHERE a.id = p_id
     AND (a.vendedor_id = public.requesting_user_id() OR public.tiene_permiso('credito_autorizar'));
$$;

-- What the approvers see (last 24 hours).
CREATE OR REPLACE FUNCTION public.autorizaciones_credito_pendientes()
RETURNS TABLE(id uuid, cliente text, numero integer, vendedor text, monto_cents bigint,
              deuda_cents bigint, limite_cents bigint, motivo text, created_at timestamptz)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
  SELECT a.id, c.nombre, c.numero, pr.full_name, a.monto_cents, a.deuda_cents,
         a.limite_cents, a.motivo, a.created_at
    FROM public.autorizaciones_credito a
    JOIN public.customers c ON c.id = a.customer_id
    LEFT JOIN public.profiles pr ON pr.id = a.vendedor_id
   WHERE a.estado = 'pendiente' AND a.created_at > now() - interval '1 day'
     AND public.tiene_permiso('credito_autorizar')
   ORDER BY a.created_at;
$$;

-- A customer's debt history, newest first.
CREATE OR REPLACE FUNCTION public.historial_credito(p_customer_id uuid)
RETURNS TABLE(created_at timestamptz, tipo text, monto_antes bigint, monto_despues bigint,
              detalle text, quien text, sale_id uuid)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
  SELECT m.created_at, m.tipo, m.monto_antes, m.monto_despues, m.detalle,
         coalesce(pr.full_name, CASE WHEN m.quien IS NULL THEN 'Sistema' ELSE '—' END), m.sale_id
    FROM public.credito_movimientos m
    LEFT JOIN public.profiles pr ON pr.id = m.quien
   WHERE m.customer_id = p_customer_id AND public.tiene_permiso('credito_autorizar')
   ORDER BY m.created_at DESC
   LIMIT 500;
$$;

REVOKE ALL ON FUNCTION public.solicitar_autorizacion_credito(uuid, jsonb, numeric) FROM public, anon;
REVOKE ALL ON FUNCTION public.resolver_autorizacion_credito(uuid, boolean) FROM public, anon;
REVOKE ALL ON FUNCTION public.cancelar_autorizacion_credito(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.autorizacion_credito_estado(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.autorizaciones_credito_pendientes() FROM public, anon;
REVOKE ALL ON FUNCTION public.historial_credito(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.solicitar_autorizacion_credito(uuid, jsonb, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.resolver_autorizacion_credito(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancelar_autorizacion_credito(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.autorizacion_credito_estado(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.autorizaciones_credito_pendientes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.historial_credito(uuid) TO authenticated;

-- ── register_loan: an accepted authorization lets a blocked note through ─
DROP FUNCTION IF EXISTS public.register_loan(jsonb, uuid, text, numeric, integer);
CREATE FUNCTION public.register_loan(
  p_items jsonb, p_customer_id uuid DEFAULT NULL::uuid, p_note text DEFAULT NULL::text,
  p_descuento_pct numeric DEFAULT NULL::numeric, p_importe_cents integer DEFAULT NULL::integer,
  p_autorizacion_id uuid DEFAULT NULL::uuid
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid          text := public.requesting_user_id();
  v_sale_id      uuid;
  v_item         jsonb;
  v_product      public.products%ROWTYPE;
  v_qty          int;
  v_unit         int;
  v_line_total   int;
  v_total        int := 0;
  v_cust         public.customers%ROWTYPE;
  v_exige        boolean;
  v_nota         text := NULLIF(btrim(p_note), '');
  v_bloqueo      text;
  v_pct          numeric;
  v_origen       text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING errcode = '28000';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'no items';
  END IF;
  IF p_importe_cents IS NOT NULL AND p_importe_cents <= 0 THEN
    RAISE EXCEPTION 'importe inválido' USING errcode = '23514';
  END IF;

  SELECT coalesce(fiado_exige_cliente, true) INTO v_exige
  FROM public.config_negocio WHERE id = 1;
  v_exige := coalesce(v_exige, true);

  IF p_customer_id IS NULL THEN
    IF v_exige THEN
      RAISE EXCEPTION 'un crédito necesita cliente: elige a quién se le fía'
        USING errcode = '23514';
    END IF;
    SELECT * INTO v_cust FROM public.customers WHERE is_system ORDER BY created_at LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'no existe el cliente Mostrador' USING errcode = '23514';
    END IF;
  ELSE
    SELECT * INTO v_cust FROM public.customers WHERE id = p_customer_id;
    IF NOT FOUND OR NOT v_cust.is_active THEN
      RAISE EXCEPTION 'cliente no encontrado o inactivo' USING errcode = '23514';
    END IF;
  END IF;

  IF v_cust.is_system THEN
    IF v_exige THEN
      RAISE EXCEPTION 'no se puede fiar a Mostrador: registra al cliente'
        USING errcode = '23514';
    END IF;
    IF v_nota IS NULL OR length(v_nota) < 5 THEN
      RAISE EXCEPTION 'fiado a Mostrador: escribe en la nota quién debe (nombre, teléfono o seña)'
        USING errcode = '23514';
    END IF;
  END IF;

  SELECT d.pct, d.origen INTO v_pct, v_origen FROM public.descuento_de_venta(v_cust.id, p_descuento_pct) d;

  INSERT INTO public.sales (status, payment_method, note, customer_id, customer_name, sold_by, total_cents, descuento_pct, descuento_origen, importe_cents)
  VALUES ('pending', NULL, v_nota, v_cust.id, v_cust.nombre, v_uid, 0, v_pct, v_origen, p_importe_cents)
  RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := (v_item->>'qty')::int;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid qty for item %', v_item;
    END IF;

    SELECT * INTO v_product FROM public.products
    WHERE id = (v_item->>'product_id')::uuid FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'product % not found', v_item->>'product_id';
    END IF;
    IF v_product.quantity < v_qty THEN
      RAISE EXCEPTION 'insufficient stock for % (have %, need %)',
        v_product.sku, v_product.quantity, v_qty USING errcode = '23514';
    END IF;

    v_unit := round(v_product.price_cents * (100 - v_pct) / 100.0)::int;
    v_line_total := v_unit * v_qty;
    v_total := v_total + v_line_total;

    INSERT INTO public.sale_items (sale_id, product_id, qty, unit_price_cents, line_total_cents, precio_lista_cents)
    VALUES (v_sale_id, v_product.id, v_qty, v_unit, v_line_total, v_product.price_cents);

    INSERT INTO public.inventory_movements (product_id, delta, reason, ref_id, created_by)
    VALUES (v_product.id, -v_qty, 'sale', v_sale_id, v_uid);
  END LOOP;

  IF p_importe_cents IS NOT NULL AND p_importe_cents < v_total THEN
    RAISE EXCEPTION 'el importe ($%) debe cubrir la nota ($%)',
      round(p_importe_cents / 100.0, 2), round(v_total / 100.0, 2) USING errcode = '23514';
  END IF;

  IF p_importe_cents IS NULL THEN
    v_bloqueo := public.credito_bloqueo(v_cust.id, v_total);
    -- Accepted for this customer, this seller and exactly this total; used once.
    IF v_bloqueo IS NOT NULL AND p_autorizacion_id IS NOT NULL THEN
      UPDATE public.autorizaciones_credito
         SET estado = 'usada', sale_id = v_sale_id
       WHERE id = p_autorizacion_id AND estado = 'aceptada'
         AND customer_id = v_cust.id AND vendedor_id = v_uid
         AND monto_cents = v_total AND resuelta_at > now() - interval '1 day';
      IF FOUND THEN
        PERFORM public.credito_log(v_cust.id, v_sale_id, p_autorizacion_id, 'autorizacion_usada',
          NULL, v_total, v_bloqueo);
        v_bloqueo := NULL;
      END IF;
    END IF;
    IF v_bloqueo IS NOT NULL THEN
      RAISE EXCEPTION 'crédito bloqueado: %', v_bloqueo USING errcode = '23514';
    END IF;
  END IF;

  UPDATE public.sales SET total_cents = v_total WHERE id = v_sale_id;
  RETURN v_sale_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.register_loan(jsonb, uuid, text, numeric, integer, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.register_loan(jsonb, uuid, text, numeric, integer, uuid) TO authenticated, service_role;

-- ── Releasing and blocking credit: dueños and encargados ─────────────────
CREATE OR REPLACE FUNCTION public.liberar_credito_hoy(p_customer_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.tiene_permiso('credito_autorizar') THEN
    RAISE EXCEPTION 'solo dueños y encargados pueden liberar crédito' USING errcode = '42501';
  END IF;
  UPDATE public.customers
     SET credito_liberado_hasta = (now() AT TIME ZONE 'America/Mexico_City')::date,
         credito_liberado_por   = public.requesting_user_id()
   WHERE id = p_customer_id AND NOT is_system;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cliente no encontrado' USING errcode = '23514';
  END IF;
END;
$function$;

-- Limit, plazo, block and release are credit decisions. A null user is the
-- system (service role), not a seller.
CREATE OR REPLACE FUNCTION public.customers_antes_de_guardar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_puede boolean := public.requesting_user_id() IS NULL OR public.tiene_permiso('credito_autorizar');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.numero IS NULL AND NOT NEW.is_system THEN
      PERFORM pg_advisory_xact_lock(hashtext('customers_numero'));
      SELECT coalesce(max(numero), 0) + 1 INTO NEW.numero FROM public.customers;
    END IF;
    IF NOT v_puede AND (NEW.bloqueo_motivo IS NOT NULL OR NEW.credito_liberado_hasta IS NOT NULL
                        OR NEW.credito_limite_cents IS NOT NULL OR NEW.credito_dias IS NOT NULL) THEN
      RAISE EXCEPTION 'solo dueños y encargados ponen el crédito de un cliente' USING errcode = '42501';
    END IF;
  ELSIF NOT v_puede AND (NEW.bloqueo_motivo IS DISTINCT FROM OLD.bloqueo_motivo
         OR NEW.credito_liberado_hasta IS DISTINCT FROM OLD.credito_liberado_hasta
         OR NEW.credito_liberado_por IS DISTINCT FROM OLD.credito_liberado_por
         OR NEW.credito_limite_cents IS DISTINCT FROM OLD.credito_limite_cents
         OR NEW.credito_dias IS DISTINCT FROM OLD.credito_dias) THEN
    RAISE EXCEPTION 'solo dueños y encargados cambian el crédito de un cliente' USING errcode = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

-- ── Sellers can't change what is owed ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.sales_credito_guardia()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_bloqueo text;
BEGIN
  IF NEW.status <> 'pending' OR NEW.importe_cents IS NOT NULL
     OR public.requesting_user_id() IS NULL OR public.tiene_permiso('credito_autorizar') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'pending' THEN
    -- 0 → total is register_loan filling in its own new note.
    IF (OLD.total_cents > 0 AND NEW.total_cents <> OLD.total_cents)
       OR (NEW.saldo_inicial AND (NEW.vence IS DISTINCT FROM OLD.vence
                                  OR NEW.created_at IS DISTINCT FROM OLD.created_at)) THEN
      RAISE EXCEPTION 'solo dueños y encargados pueden cambiar el monto de una deuda' USING errcode = '42501';
    END IF;
  ELSE
    -- A paid sale turned into a credit note is new debt: same rules as a note.
    v_bloqueo := public.credito_bloqueo(NEW.customer_id, NEW.total_cents);
    IF v_bloqueo IS NOT NULL THEN
      RAISE EXCEPTION 'crédito bloqueado: %', v_bloqueo USING errcode = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS sales_credito_guardia ON public.sales;
CREATE TRIGGER sales_credito_guardia BEFORE UPDATE ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.sales_credito_guardia();

-- ── Audit triggers ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.sales_credito_movimiento()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.customer_id IS NULL OR NEW.importe_cents IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'pending' AND NEW.total_cents > 0 THEN
      PERFORM public.credito_log(NEW.customer_id, NEW.id, NULL,
        CASE WHEN NEW.saldo_inicial THEN 'saldo_inicial' ELSE 'nota' END,
        0, NEW.total_cents, NEW.note);
    END IF;
  ELSIF OLD.status = 'pending' AND NEW.status = 'void' THEN
    PERFORM public.credito_log(NEW.customer_id, NEW.id, NULL, 'nota_cancelada',
      OLD.total_cents, 0, NEW.note);
  ELSIF OLD.status <> 'pending' AND NEW.status = 'pending' THEN
    PERFORM public.credito_log(NEW.customer_id, NEW.id, NULL, 'venta_a_credito',
      0, NEW.total_cents, NEW.note);
  ELSIF OLD.status = 'pending' AND NEW.status = 'pending' THEN
    IF NEW.total_cents <> OLD.total_cents THEN
      PERFORM public.credito_log(NEW.customer_id, NEW.id, NULL,
        CASE WHEN OLD.total_cents = 0 THEN 'nota'
             WHEN NEW.saldo_inicial THEN 'saldo_inicial_editado' ELSE 'nota_editada' END,
        OLD.total_cents, NEW.total_cents, NEW.note);
    ELSIF NEW.saldo_inicial AND (NEW.vence IS DISTINCT FROM OLD.vence
                                 OR NEW.created_at IS DISTINCT FROM OLD.created_at
                                 OR NEW.note IS DISTINCT FROM OLD.note) THEN
      PERFORM public.credito_log(NEW.customer_id, NEW.id, NULL, 'saldo_inicial_editado',
        OLD.total_cents, NEW.total_cents, NEW.note);
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;
DROP TRIGGER IF EXISTS sales_credito_movimiento ON public.sales;
CREATE TRIGGER sales_credito_movimiento AFTER INSERT OR UPDATE ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.sales_credito_movimiento();

CREATE OR REPLACE FUNCTION public.sale_pagos_credito_movimiento()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  s public.sales%ROWTYPE;
  v_resta bigint;
BEGIN
  SELECT * INTO s FROM public.sales WHERE id = NEW.sale_id;
  IF s.customer_id IS NULL OR s.importe_cents IS NOT NULL THEN RETURN NULL; END IF;
  v_resta := s.total_cents - public.fiado_pagado(s.id);
  PERFORM public.credito_log(s.customer_id, s.id, NULL, 'abono',
    v_resta + NEW.monto_cents, v_resta, NEW.metodo);
  RETURN NULL;
END;
$function$;
DROP TRIGGER IF EXISTS sale_pagos_credito_movimiento ON public.sale_pagos;
CREATE TRIGGER sale_pagos_credito_movimiento AFTER INSERT ON public.sale_pagos
  FOR EACH ROW EXECUTE FUNCTION public.sale_pagos_credito_movimiento();

CREATE OR REPLACE FUNCTION public.customers_credito_movimiento()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  o public.customers%ROWTYPE;
BEGIN
  IF NEW.is_system THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN o := OLD; END IF;
  IF NEW.credito_limite_cents IS DISTINCT FROM o.credito_limite_cents THEN
    PERFORM public.credito_log(NEW.id, NULL, NULL, 'limite', o.credito_limite_cents, NEW.credito_limite_cents, NULL);
  END IF;
  IF NEW.credito_dias IS DISTINCT FROM o.credito_dias THEN
    PERFORM public.credito_log(NEW.id, NULL, NULL, 'plazo', o.credito_dias, NEW.credito_dias, NULL);
  END IF;
  IF NEW.bloqueo_motivo IS DISTINCT FROM o.bloqueo_motivo THEN
    PERFORM public.credito_log(NEW.id, NULL, NULL,
      CASE WHEN NEW.bloqueo_motivo IS NULL THEN 'desbloqueo' ELSE 'bloqueo' END,
      NULL, NULL, coalesce(NEW.bloqueo_motivo, o.bloqueo_motivo));
  END IF;
  IF NEW.credito_liberado_hasta IS DISTINCT FROM o.credito_liberado_hasta
     AND NEW.credito_liberado_hasta IS NOT NULL THEN
    PERFORM public.credito_log(NEW.id, NULL, NULL, 'liberado_hoy', NULL, NULL, NULL);
  END IF;
  RETURN NULL;
END;
$function$;
DROP TRIGGER IF EXISTS customers_credito_movimiento ON public.customers;
CREATE TRIGGER customers_credito_movimiento AFTER INSERT OR UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.customers_credito_movimiento();

-- ── Saldo inicial: only dueños and encargados register or edit it ────────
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
  IF NOT public.tiene_permiso('credito_autorizar') THEN
    RAISE EXCEPTION 'solo dueños y encargados registran deudas de inicio' USING errcode = '42501';
  END IF;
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

CREATE OR REPLACE FUNCTION public.editar_saldo_inicial(
  p_sale_id uuid,
  p_monto_cents integer,
  p_fecha date,
  p_vence date,
  p_nota text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  s        public.sales%ROWTYPE;
  v_pagado int;
BEGIN
  IF NOT public.tiene_permiso('credito_autorizar') THEN
    RAISE EXCEPTION 'solo dueños y encargados editan deudas de inicio' USING errcode = '42501';
  END IF;
  SELECT * INTO s FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND OR NOT s.saldo_inicial OR s.status <> 'pending' THEN
    RAISE EXCEPTION 'deuda de inicio no encontrada o ya pagada' USING errcode = '23514';
  END IF;
  IF p_fecha IS NULL OR p_fecha > (now() AT TIME ZONE 'America/Mexico_City')::date THEN
    RAISE EXCEPTION 'la fecha de la deuda no puede ser futura' USING errcode = '23514';
  END IF;
  IF p_vence IS NOT NULL AND p_vence < p_fecha THEN
    RAISE EXCEPTION 'el vencimiento no puede ser antes de la fecha de la deuda' USING errcode = '23514';
  END IF;
  v_pagado := public.fiado_pagado(s.id);
  IF p_monto_cents IS NULL OR p_monto_cents <= 0 OR p_monto_cents < v_pagado THEN
    RAISE EXCEPTION 'el monto no puede ser menor a lo ya abonado ($%)',
      to_char(v_pagado / 100.0, 'FM999,999,990.00') USING errcode = '23514';
  END IF;

  UPDATE public.sales
     SET total_cents = p_monto_cents,
         vence = p_vence,
         created_at = (p_fecha + time '12:00') AT TIME ZONE 'America/Mexico_City',
         note = 'Saldo inicial' || coalesce(' · vence ' || to_char(p_vence, 'DD/MM/YYYY'), '')
                  || coalesce(' · ' || nullif(btrim(p_nota), ''), ''),
         status = CASE WHEN p_monto_cents = v_pagado THEN 'completed' ELSE status END,
         settled_at = CASE WHEN p_monto_cents = v_pagado THEN now() ELSE settled_at END
   WHERE id = s.id;
END;
$$;
REVOKE ALL ON FUNCTION public.editar_saldo_inicial(uuid, integer, date, date, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.editar_saldo_inicial(uuid, integer, date, date, text) TO authenticated;
