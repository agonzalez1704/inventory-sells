-- A purchase born from a sale is booked as received the moment it is sold, so
-- its state never said whether somebody had actually fetched the pieces.
ALTER TABLE public.compras
  ADD COLUMN IF NOT EXISTS recogida_at  timestamptz,
  ADD COLUMN IF NOT EXISTS recogida_por text;

-- Which person is handling the chat; null while it waits for someone.
ALTER TABLE public.conversaciones ADD COLUMN IF NOT EXISTS asesor_id text;

-- Set while the chat is about what the customer owes.
ALTER TABLE public.conversaciones ADD COLUMN IF NOT EXISTS cobranza_at timestamptz;
