-- Ruli's customer types: público, mayoreo, técnico and taller.
ALTER TABLE public.customers DROP CONSTRAINT IF EXISTS customers_tipo_check;
ALTER TABLE public.customers ADD CONSTRAINT customers_tipo_check
  CHECK (tipo = ANY (ARRAY['publico'::text, 'mayoreo'::text, 'tecnico'::text, 'taller'::text]));
