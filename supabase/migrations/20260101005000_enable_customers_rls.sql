-- ============================================================================
-- 50. Habilitar RLS para customers
--
-- La migracion 40 definio policies para customers pero nunca habilito
-- row level security. Supabase linter reporta: Policy Exists RLS Disabled
-- y RLS Disabled in Public.
-- ============================================================================

alter table public.customers enable row level security;
