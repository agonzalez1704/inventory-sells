-- The supplier answers an order with a photo of the ticket. What it charged
-- for each piece (IVA included, like our costs) sits next to our cost, so the
-- purchase shows whether they agree and keeps doing so if the cost is fixed.
ALTER TABLE public.compra_items
  ADD COLUMN IF NOT EXISTS costo_proveedor_cents bigint CHECK (costo_proveedor_cents > 0);

-- When a ticket arrived, read or not: a ticket the AI could not read is one a
-- person has to look at.
ALTER TABLE public.compras ADD COLUMN IF NOT EXISTS ticket_at timestamptz;

ALTER TABLE public.role_notification_prefs
  DROP CONSTRAINT role_notification_prefs_kind_check,
  ADD CONSTRAINT role_notification_prefs_kind_check
    CHECK (kind IN ('venta','fiado','abono','cancelacion','garantia','costo'));

-- Sales, purchasing and admins. Editable by role in Configuración.
INSERT INTO public.role_notification_prefs (role_id, kind)
SELECT DISTINCT role_id, 'costo'
  FROM public.role_permissions
 WHERE permiso IN ('pos_vender', 'abastecer', 'admin_total')
ON CONFLICT DO NOTHING;
