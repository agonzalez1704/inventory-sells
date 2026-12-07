-- Ruli: one QR per sale, printed on the ticket. The link carries a long random
-- key; with it anyone reads the sale (folio, pieces, total, where it stands),
-- never phone, address or debt. Who scans while signed in decides what
-- happens: a seller takes the sale (it counts as theirs), a surtidor takes it
-- for picking, a repartidor takes the delivery once it is surtida — and the
-- customer is told on WhatsApp it is on its way. Every reassignment is kept.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS qr_token text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', ''),
  ADD COLUMN IF NOT EXISTS repartidor_id text,
  ADD COLUMN IF NOT EXISTS en_camino_at timestamptz,
  ADD COLUMN IF NOT EXISTS entregada_at timestamptz,
  ADD COLUMN IF NOT EXISTS entregada_por text,
  ADD COLUMN IF NOT EXISTS entrega_recibio text;

CREATE UNIQUE INDEX IF NOT EXISTS sales_qr_token_key ON public.sales (qr_token);
CREATE INDEX IF NOT EXISTS sales_repartidor_idx ON public.sales (repartidor_id) WHERE repartidor_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.sale_asignaciones (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id    uuid NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  tipo       text NOT NULL CHECK (tipo IN ('vendedor', 'repartidor', 'surtidor')),
  de         text,
  a          text,
  por        text NOT NULL,
  deshecha   boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sale_asignaciones_sale_idx ON public.sale_asignaciones (sale_id, created_at);
ALTER TABLE public.sale_asignaciones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "authenticated read sale_asignaciones" ON public.sale_asignaciones;
CREATE POLICY "authenticated read sale_asignaciones" ON public.sale_asignaciones
  FOR SELECT TO authenticated USING (public.requesting_user_id() IS NOT NULL);
REVOKE ALL ON public.sale_asignaciones FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sale_asignaciones FROM authenticated;

-- The repartidor: sees their deliveries and what they scan, nothing else.
INSERT INTO public.roles (slug, name, description, is_system)
VALUES ('repartidor', 'Repartidor', 'Entrega pedidos a domicilio: escanea el QR del ticket y marca entregada.', true)
ON CONFLICT (slug) DO NOTHING;
INSERT INTO public.role_permissions (role_id, permiso)
SELECT id, 'repartir' FROM public.roles WHERE slug = 'repartidor'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.rol_de(p_uid text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT r.slug FROM public.profiles p JOIN public.roles r ON r.id = p.role_id WHERE p.id = p_uid;
$function$;
REVOKE ALL ON FUNCTION public.rol_de(text) FROM PUBLIC, anon, authenticated;

-- One scan. Returns what happened, for the screen and the app's notices:
--   {r, sale_id, de?, quien?}
--   r: lectura | ya_tuya | asignada | de_otro | tomada | surtido |
--      no_domicilio | no_lista | en_camino | de_otro_repartidor | entregada
CREATE OR REPLACE FUNCTION public.venta_escanear(p_token text, p_forzar boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid  text := public.requesting_user_id();
  v_rol  text;
  v_s    public.sales%ROWTYPE;
  v_asig uuid;
  nombre text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  SELECT * INTO v_s FROM public.sales WHERE qr_token = p_token AND status <> 'void' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'venta no encontrada' USING errcode = '23514'; END IF;
  v_rol := public.rol_de(v_uid);

  IF v_rol = 'vendedor' THEN
    IF v_s.sold_by = v_uid THEN
      RETURN jsonb_build_object('r', 'ya_tuya', 'sale_id', v_s.id);
    END IF;
    IF v_s.sold_by IS NOT NULL AND v_s.sold_by <> 'online' AND NOT p_forzar THEN
      SELECT full_name INTO nombre FROM public.profiles WHERE id = v_s.sold_by;
      RETURN jsonb_build_object('r', 'de_otro', 'sale_id', v_s.id, 'quien', coalesce(nombre, 'otro vendedor'));
    END IF;
    -- An online order taken by scanning gets its delivery from the order, as
    -- with "Tomar venta".
    IF v_s.sold_by = 'online' THEN
      PERFORM public.nota_online_tomar(v_s.id);
    ELSE
      UPDATE public.sales SET sold_by = v_uid WHERE id = v_s.id;
    END IF;
    INSERT INTO public.sale_asignaciones (sale_id, tipo, de, a, por)
    VALUES (v_s.id, 'vendedor', v_s.sold_by, v_uid, v_uid) RETURNING id INTO v_asig;
    RETURN jsonb_build_object('r', 'asignada', 'sale_id', v_s.id, 'de', v_s.sold_by, 'asignacion', v_asig);
  END IF;

  IF v_rol IN ('surtidor', 'jefe_almacen') THEN
    IF v_s.surtido_estado = 'por_tomar' THEN
      UPDATE public.sales
         SET surtido_estado = 'surtiendo', surtidor_id = v_uid, surtido_tomado_at = now()
       WHERE id = v_s.id;
      INSERT INTO public.sale_asignaciones (sale_id, tipo, de, a, por)
      VALUES (v_s.id, 'surtidor', NULL, v_uid, v_uid);
      RETURN jsonb_build_object('r', 'tomada', 'sale_id', v_s.id);
    END IF;
    SELECT full_name INTO nombre FROM public.profiles WHERE id = v_s.surtidor_id;
    RETURN jsonb_build_object('r', 'surtido', 'sale_id', v_s.id, 'quien', nombre);
  END IF;

  IF v_rol = 'repartidor' THEN
    IF v_s.entrega IS DISTINCT FROM 'domicilio' THEN
      RETURN jsonb_build_object('r', 'no_domicilio', 'sale_id', v_s.id);
    END IF;
    IF v_s.entregada_at IS NOT NULL THEN
      RETURN jsonb_build_object('r', 'entregada', 'sale_id', v_s.id);
    END IF;
    IF v_s.repartidor_id = v_uid THEN
      RETURN jsonb_build_object('r', 'ya_tuya', 'sale_id', v_s.id);
    END IF;
    IF v_s.repartidor_id IS NOT NULL THEN
      SELECT full_name INTO nombre FROM public.profiles WHERE id = v_s.repartidor_id;
      RETURN jsonb_build_object('r', 'de_otro_repartidor', 'sale_id', v_s.id, 'quien', coalesce(nombre, 'otro repartidor'));
    END IF;
    IF v_s.surtido_estado IS DISTINCT FROM 'surtida' THEN
      SELECT full_name INTO nombre FROM public.profiles WHERE id = v_s.surtidor_id;
      RETURN jsonb_build_object('r', 'no_lista', 'sale_id', v_s.id, 'quien', nombre,
                                'estado', v_s.surtido_estado);
    END IF;
    UPDATE public.sales SET repartidor_id = v_uid, en_camino_at = now() WHERE id = v_s.id;
    INSERT INTO public.sale_asignaciones (sale_id, tipo, de, a, por)
    VALUES (v_s.id, 'repartidor', NULL, v_uid, v_uid) RETURNING id INTO v_asig;
    RETURN jsonb_build_object('r', 'en_camino', 'sale_id', v_s.id, 'asignacion', v_asig);
  END IF;

  RETURN jsonb_build_object('r', 'lectura', 'sale_id', v_s.id);
END;
$function$;

-- "Deshacer", for whoever scanned, within 5 minutes, if nothing came after.
CREATE OR REPLACE FUNCTION public.venta_deshacer_asignacion(p_asig uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid text := public.requesting_user_id();
  v_a   public.sale_asignaciones%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  SELECT * INTO v_a FROM public.sale_asignaciones
   WHERE id = p_asig AND por = v_uid AND NOT deshecha AND created_at > now() - interval '5 minutes'
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ya no se puede deshacer' USING errcode = '23514'; END IF;
  IF EXISTS (SELECT 1 FROM public.sale_asignaciones
              WHERE sale_id = v_a.sale_id AND tipo = v_a.tipo AND created_at > v_a.created_at AND NOT deshecha) THEN
    RAISE EXCEPTION 'ya no se puede deshacer' USING errcode = '23514';
  END IF;
  IF v_a.tipo = 'vendedor' THEN
    UPDATE public.sales SET sold_by = v_a.de WHERE id = v_a.sale_id AND sold_by = v_uid;
  ELSIF v_a.tipo = 'repartidor' THEN
    UPDATE public.sales SET repartidor_id = NULL, en_camino_at = NULL
     WHERE id = v_a.sale_id AND repartidor_id = v_uid AND entregada_at IS NULL;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'ya no se puede deshacer' USING errcode = '23514'; END IF;
  UPDATE public.sale_asignaciones SET deshecha = true WHERE id = p_asig;
END;
$function$;

-- Delivered: by the repartidor who has it, or the seller who owns the sale.
CREATE OR REPLACE FUNCTION public.entrega_marcar(p_sale_id uuid, p_recibio text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid text := public.requesting_user_id();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  UPDATE public.sales
     SET entregada_at = now(), entregada_por = v_uid,
         entrega_recibio = nullif(left(btrim(coalesce(p_recibio, '')), 120), '')
   WHERE id = p_sale_id AND entregada_at IS NULL AND status <> 'void'
     AND (repartidor_id = v_uid OR sold_by = v_uid);
  IF NOT FOUND THEN RAISE EXCEPTION 'no puedes marcar esta entrega' USING errcode = '23514'; END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.venta_escanear(text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.venta_deshacer_asignacion(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.entrega_marcar(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.venta_escanear(text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.venta_deshacer_asignacion(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.entrega_marcar(uuid, text) TO authenticated;
