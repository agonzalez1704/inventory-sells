-- Ruli: a delivery waits for the seller's "lista para recoger" before a
-- repartidor can take it. Picking (surtida) means the pieces are together;
-- "lista" means the seller checked them, packed them and left them at the
-- counter. Sales that never went through picking can be marked lista too.
-- Repartidores see what is lista and nobody took yet.

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS lista_reparto_at timestamptz,
  ADD COLUMN IF NOT EXISTS lista_reparto_por text;

CREATE INDEX IF NOT EXISTS sales_lista_reparto_idx ON public.sales (lista_reparto_at)
  WHERE lista_reparto_at IS NOT NULL AND repartidor_id IS NULL AND entregada_at IS NULL;

-- Lista (or back to not lista, while no repartidor took it): by the seller who
-- owns the sale, or credito_autorizar (encargado; the dueño via admin_total).
-- Returns the customer's name, for the repartidores' notice.
CREATE OR REPLACE FUNCTION public.entrega_lista(p_sale_id uuid, p_lista boolean DEFAULT true) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid text := public.requesting_user_id();
  v_s   public.sales%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated' USING errcode = '28000'; END IF;
  SELECT * INTO v_s FROM public.sales WHERE id = p_sale_id AND status <> 'void' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'venta no encontrada' USING errcode = '23514'; END IF;
  IF v_s.sold_by IS DISTINCT FROM v_uid AND NOT public.tiene_permiso('credito_autorizar') THEN
    RAISE EXCEPTION 'solo el vendedor de la nota o un encargado la marcan lista' USING errcode = '42501';
  END IF;
  IF v_s.entrega IS DISTINCT FROM 'domicilio' THEN
    RAISE EXCEPTION 'esta venta no lleva envío a domicilio' USING errcode = '23514';
  END IF;
  IF v_s.repartidor_id IS NOT NULL OR v_s.entregada_at IS NOT NULL THEN
    RAISE EXCEPTION 'ya salió con un repartidor' USING errcode = '23514';
  END IF;
  IF p_lista AND v_s.surtido_estado IN ('por_tomar', 'surtiendo') THEN
    RAISE EXCEPTION 'todavía se está surtiendo' USING errcode = '23514';
  END IF;
  UPDATE public.sales
     SET lista_reparto_at  = CASE WHEN p_lista THEN now() END,
         lista_reparto_por = CASE WHEN p_lista THEN v_uid END
   WHERE id = p_sale_id;
  RETURN coalesce(v_s.customer_name, 'Mostrador');
END;
$function$;

-- Same scan as before; the repartidor's branch now waits for "lista" instead
-- of "surtida". no_lista carries estado: por_tomar | surtiendo (still picking)
-- or por_marcar (picked, the seller has not marked it lista).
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
    IF v_s.surtido_estado IN ('por_tomar', 'surtiendo') THEN
      SELECT full_name INTO nombre FROM public.profiles WHERE id = v_s.surtidor_id;
      RETURN jsonb_build_object('r', 'no_lista', 'sale_id', v_s.id, 'quien', nombre,
                                'estado', v_s.surtido_estado);
    END IF;
    IF v_s.lista_reparto_at IS NULL THEN
      SELECT full_name INTO nombre FROM public.profiles WHERE id = v_s.sold_by;
      RETURN jsonb_build_object('r', 'no_lista', 'sale_id', v_s.id, 'quien', nombre,
                                'estado', 'por_marcar');
    END IF;
    UPDATE public.sales SET repartidor_id = v_uid, en_camino_at = now() WHERE id = v_s.id;
    INSERT INTO public.sale_asignaciones (sale_id, tipo, de, a, por)
    VALUES (v_s.id, 'repartidor', NULL, v_uid, v_uid) RETURNING id INTO v_asig;
    RETURN jsonb_build_object('r', 'en_camino', 'sale_id', v_s.id, 'asignacion', v_asig);
  END IF;

  RETURN jsonb_build_object('r', 'lectura', 'sale_id', v_s.id);
END;
$function$;

REVOKE ALL ON FUNCTION public.entrega_lista(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.entrega_lista(uuid, boolean) TO authenticated;
