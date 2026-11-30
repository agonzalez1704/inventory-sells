-- One piece, one photo, in every almacén.
--
-- The same part lives as one row per almacén (Mostrador, CEDIS León,
-- Guadalajara). A photo uploaded on the CEDIS row never reached the Mostrador
-- row: the owner had to upload FLECHA 6738047 twice. And replacing the photo on
-- one row deleted the storage object a sibling still pointed at.
--
-- "Same piece" = same SKU AND same brand. The same number under another brand
-- (Baslo reused SYD numbers) is a conversion — another product with its own
-- price and stock — so it keeps its own photo.

-- Brand as compared here: case and spaces don't make another brand.
CREATE OR REPLACE FUNCTION public.marca_pieza(p_brand text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$ SELECT upper(btrim(coalesce(p_brand, ''))) $$;

-- Setting (or clearing) the main photo now sets it on every almacén's row of
-- the piece. The gallery (product_images) stays per row.
CREATE OR REPLACE FUNCTION public.set_product_image(
  p_product_id uuid,
  p_url        text,
  p_key        text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid   text := public.requesting_user_id();
  v_sku   text;
  v_marca text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING errcode = '28000';
  END IF;

  SELECT sku, public.marca_pieza(brand) INTO v_sku, v_marca
    FROM public.products
   WHERE id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'producto no encontrado';
  END IF;

  UPDATE public.products
     SET image_url = p_url, image_key = p_key
   WHERE sku = v_sku
     AND public.marca_pieza(brand) = v_marca
     AND (image_url IS DISTINCT FROM p_url OR image_key IS DISTINCT FROM p_key);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_product_image(uuid, text, text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.set_product_image(uuid, text, text) TO authenticated;

-- A row created later (new almacén, import) starts with the piece's photo.
CREATE OR REPLACE FUNCTION public.products_foto_de_la_pieza()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.image_url IS NULL THEN
    SELECT p.image_url, p.image_key INTO NEW.image_url, NEW.image_key
      FROM public.products p
     WHERE p.sku = NEW.sku
       AND public.marca_pieza(p.brand) = public.marca_pieza(NEW.brand)
       AND p.image_url IS NOT NULL
     ORDER BY p.image_key IS NULL, p.created_at
     LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS products_foto_de_la_pieza ON public.products;
CREATE TRIGGER products_foto_de_la_pieza
  BEFORE INSERT ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_foto_de_la_pieza();

-- Rows already missing the photo their sibling has.
UPDATE public.products t
   SET image_url = s.image_url, image_key = s.image_key
  FROM (
    SELECT DISTINCT ON (sku, public.marca_pieza(brand))
           sku, public.marca_pieza(brand) AS marca, image_url, image_key
      FROM public.products
     WHERE image_url IS NOT NULL
     ORDER BY sku, public.marca_pieza(brand), image_key IS NULL, created_at
  ) s
 WHERE t.image_url IS NULL
   AND t.sku = s.sku
   AND public.marca_pieza(t.brand) = s.marca;
