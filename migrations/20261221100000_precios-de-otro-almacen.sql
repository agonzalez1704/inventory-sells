-- A warehouse that sells at another one's price list. At Ruli, COL SAN MIGUEL
-- and CEDIS LEON are two branches of the same supplier with one list: the owner
-- loads it once, in CEDIS LEON, and San Miguel follows it.
--
-- A part only takes the price of the same clave when the brand agrees or the
-- follower has none: a repeated clave from another brand is another part.
ALTER TABLE public.inventories
  ADD COLUMN IF NOT EXISTS precios_de uuid REFERENCES public.inventories(id) ON DELETE SET NULL;

-- A part that arrives (or is left) without price takes it from the source.
CREATE OR REPLACE FUNCTION public.products_tomar_precio()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE v_precio integer; v_costo integer;
BEGIN
  SELECT o.price_cents, o.cost_cents INTO v_precio, v_costo
    FROM public.inventories i
    JOIN public.products o ON o.inventory_id = i.precios_de AND o.sku = NEW.sku
   WHERE i.id = NEW.inventory_id
     AND o.price_cents > 0
     AND (NEW.brand IS NULL OR NEW.brand = o.brand);
  IF FOUND THEN
    NEW.price_cents := v_precio;
    IF NEW.cost_cents = 0 THEN NEW.cost_cents := v_costo; END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS products_tomar_precio ON public.products;
CREATE TRIGGER products_tomar_precio
  BEFORE INSERT OR UPDATE OF price_cents, brand ON public.products
  FOR EACH ROW WHEN (NEW.price_cents = 0)
  EXECUTE FUNCTION public.products_tomar_precio();

-- A price or cost that changes at the source reaches its followers.
CREATE OR REPLACE FUNCTION public.products_pasar_precio()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.price_cents = OLD.price_cents AND NEW.cost_cents = OLD.cost_cents THEN
    RETURN NULL;
  END IF;
  UPDATE public.products d
     SET price_cents = NEW.price_cents,
         cost_cents = CASE WHEN NEW.cost_cents > 0 THEN NEW.cost_cents ELSE d.cost_cents END
    FROM public.inventories i
   WHERE i.precios_de = NEW.inventory_id
     AND d.inventory_id = i.id
     AND d.sku = NEW.sku
     AND (d.brand IS NULL OR d.brand = NEW.brand);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS products_pasar_precio ON public.products;
CREATE TRIGGER products_pasar_precio
  AFTER INSERT OR UPDATE OF price_cents, cost_cents ON public.products
  FOR EACH ROW WHEN (NEW.price_cents > 0)
  EXECUTE FUNCTION public.products_pasar_precio();

REVOKE ALL ON FUNCTION public.products_tomar_precio(), public.products_pasar_precio() FROM PUBLIC;

-- Ruli only: no other shop has these two warehouses.
UPDATE public.inventories d
   SET precios_de = o.id
  FROM public.inventories o
 WHERE d.name = 'COL SAN MIGUEL' AND o.name = 'CEDIS LEON';

-- What is already loaded without price: the first trigger fills it.
UPDATE public.products p
   SET price_cents = 0
  FROM public.inventories i
 WHERE i.id = p.inventory_id AND i.precios_de IS NOT NULL AND p.price_cents = 0;
