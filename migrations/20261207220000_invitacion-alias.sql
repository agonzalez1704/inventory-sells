-- The name the owner gives a person when inviting them ("Pepe mostrador").
-- It becomes profiles.full_name on first sign-in, so every sale, cut and quote
-- shows the owner's name for them instead of whatever their account says.
ALTER TABLE public.user_invites ADD COLUMN IF NOT EXISTS alias text;
