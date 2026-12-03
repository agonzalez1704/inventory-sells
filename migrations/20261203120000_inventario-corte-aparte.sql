-- An inventory flagged corte_aparte is somebody else's merchandise the shop
-- sells for them (the temporary warehouse Víctor keeps): its sales show in a
-- section of their own in the corte, so the day's figures separate what is
-- the shop's from what has to be settled with them.
ALTER TABLE public.inventories ADD COLUMN IF NOT EXISTS corte_aparte boolean NOT NULL DEFAULT false;
