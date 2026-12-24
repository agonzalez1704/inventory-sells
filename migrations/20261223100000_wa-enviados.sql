-- WhatsApp messages already accounted for, by Meta's id: every one the app
-- sends, plus each one a person sent from the phone or Kapso's inbox once it
-- is in the thread. Kapso reports ours and theirs alike ("cloud_api"), so this
-- is what tells them apart and keeps a retried webhook from storing twice.
CREATE TABLE IF NOT EXISTS public.wa_enviados (
  wamid      text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Server only: no policies, no access for the browser's roles.
ALTER TABLE public.wa_enviados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wa_enviados FROM anon, authenticated;
GRANT SELECT, INSERT ON public.wa_enviados TO service_role;
