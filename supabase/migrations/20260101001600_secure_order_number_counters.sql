-- =====================================================================
-- 16. Cierra el acceso directo a order_number_counters
--
-- La tabla nacio en la migracion 15 sin RLS. En Supabase los privilegios por
-- defecto otorgan ALL a anon/authenticated sobre las tablas nuevas de `public`;
-- con la clave anon (publica, va embebida en la web) cualquiera podia leer,
-- escribir o incluso TRUNCATE el contador y romper la numeracion de ordenes.
--
-- El unico consumidor es la funcion SECURITY DEFINER next_order_number(), que
-- corre como owner y no necesita que anon/authenticated tengan acceso. Se
-- habilita RLS sin policies (deniega a anon/authenticated) y se revocan los
-- privilegios explicitamente como defensa en profundidad.
-- =====================================================================

alter table public.order_number_counters enable row level security;

revoke all on public.order_number_counters from anon, authenticated;