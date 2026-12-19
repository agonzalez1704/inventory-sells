-- Tell the dueños when costs, prices or stock drop to 0. On 2026-12-19 a file
-- without a stock column zeroed 8,753 parts and nobody heard about it.
-- Caught by triggers, not by the screens: imports, price lists and hand edits
-- all end up writing to these two tables.

CREATE TABLE IF NOT EXISTS public.alertas_cero (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campo      text NOT NULL CHECK (campo IN ('costo', 'precio', 'existencia')),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  antes      int  NOT NULL,
  por        text,
  ref_id     uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  avisado_at timestamptz
);
CREATE INDEX IF NOT EXISTS alertas_cero_pendientes ON public.alertas_cero (created_at) WHERE avisado_at IS NULL;
ALTER TABLE public.alertas_cero ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.alertas_cero FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.products_avisar_cero() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.cost_cents > 0 AND NEW.cost_cents = 0 THEN
    INSERT INTO public.alertas_cero (campo, product_id, antes, por)
    VALUES ('costo', NEW.id, OLD.cost_cents, public.requesting_user_id());
  END IF;
  IF OLD.price_cents > 0 AND NEW.price_cents = 0 THEN
    INSERT INTO public.alertas_cero (campo, product_id, antes, por)
    VALUES ('precio', NEW.id, OLD.price_cents, public.requesting_user_id());
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS products_avisar_cero ON public.products;
CREATE TRIGGER products_avisar_cero AFTER UPDATE OF cost_cents, price_cents ON public.products
  FOR EACH ROW
  WHEN ((OLD.cost_cents > 0 AND NEW.cost_cents = 0) OR (OLD.price_cents > 0 AND NEW.price_cents = 0))
  EXECUTE FUNCTION public.products_avisar_cero();

-- Selling the last piece is normal; an import or an adjustment emptying it is
-- what we watch. Runs after movements_apply (triggers fire by name).
CREATE OR REPLACE FUNCTION public.movements_avisar_cero() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO public.alertas_cero (campo, product_id, antes, por, ref_id)
  SELECT 'existencia', p.id, -NEW.delta, NEW.created_by, NEW.ref_id
    FROM public.products p
   WHERE p.id = NEW.product_id AND p.quantity <= 0 AND p.quantity - NEW.delta > 0;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS movements_avisar_cero ON public.inventory_movements;
CREATE TRIGGER movements_avisar_cero AFTER INSERT ON public.inventory_movements
  FOR EACH ROW
  WHEN (NEW.delta < 0 AND NEW.reason IN ('import', 'adjustment'))
  EXECUTE FUNCTION public.movements_avisar_cero();

-- Takes what is pending, marks it, and returns one line per incident. Waits for
-- a quiet minute so a file sent in chunks is one notice, but never over 10.
-- Costs and prices: any. Stock: from 20 parts on; a few at a time is a count.
CREATE OR REPLACE FUNCTION public.alertas_cero_tomar()
RETURNS TABLE (campo text, inventario text, quien text, archivo text, productos bigint, piezas bigint, ejemplo text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.alertas_cero WHERE avisado_at IS NULL
    HAVING max(created_at) < now() - interval '1 minute' OR min(created_at) < now() - interval '10 minutes'
  ) THEN RETURN; END IF;

  RETURN QUERY
  WITH t AS (
    UPDATE public.alertas_cero SET avisado_at = now() WHERE avisado_at IS NULL RETURNING *
  )
  SELECT t.campo, i.name, max(pr.full_name), max(b.filename),
         count(DISTINCT t.product_id), sum(t.antes)::bigint, min(p.sku)
    FROM t
    JOIN public.products p ON p.id = t.product_id
    JOIN public.inventories i ON i.id = p.inventory_id
    LEFT JOIN public.profiles pr ON pr.id = t.por
    LEFT JOIN public.import_batches b ON b.id = t.ref_id
   -- Already put back: nothing to warn about.
   WHERE CASE t.campo WHEN 'costo' THEN p.cost_cents WHEN 'precio' THEN p.price_cents ELSE p.quantity END <= 0
   GROUP BY t.campo, i.name, t.por
  HAVING t.campo <> 'existencia' OR count(DISTINCT t.product_id) >= 20
   ORDER BY 5 DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.products_avisar_cero(), public.movements_avisar_cero(), public.alertas_cero_tomar()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.alertas_cero_tomar() TO service_role;
