-- Delivery time in hours, for a warehouse close enough that a day count says
-- nothing: San Miguel arrives in 3 hours, Guadalajara in 2 business days.
-- One or the other, never both.
ALTER TABLE public.inventories
  ADD COLUMN IF NOT EXISTS entrega_horas smallint;

ALTER TABLE public.inventories DROP CONSTRAINT IF EXISTS inventories_entrega_horas_check;
ALTER TABLE public.inventories ADD CONSTRAINT inventories_entrega_horas_check
  CHECK (entrega_horas IS NULL OR (entrega_horas BETWEEN 1 AND 72 AND entrega_dias_habiles IS NULL));

COMMENT ON COLUMN public.inventories.entrega_horas IS
  'Horas en llegar desde este inventario. Excluye a entrega_dias_habiles. NULL = no se mide en horas.';
