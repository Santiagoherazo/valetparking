-- =====================================================================
-- 22. RLS: evaluar una sola vez las condiciones constantes
-- =====================================================================
--
-- Sintoma: leer el dataset completo bajo RLS costaba ~2.3 s, y con 30
-- dispositivos en paralelo cada RPC `dataset_load()` superaba el
-- `statement_timeout` de 8 s y se cancelaba.
--
-- Causa: las politicas llaman `has_permission(...)`, `can_access_branch(...)`,
-- `has_global_scope()`, `current_branch_id()` y `auth.uid()`. Aunque todas
-- dependen solo de la sesion (no de la fila), Postgres evalua una funcion en el
-- filtro por cada fila del scan. Con ~800 filas el costo se multiplica.
--
-- Arreglo: envolver esas llamadas constantes en `(select ...)`. Una subconsulta
-- no correlacionada se convierte en un `InitPlan` y se ejecuta UNA vez por
-- consulta. Es la misma expresion, misma semantica y mismas visibilidades; solo
-- cambia cuantas veces se calcula.
--
-- `can_access_branch(x)` se expande a su definicion
-- `has_global_scope() or (x = current_branch_id())` para poder envolver tambien
-- las partes constantes (dejarlo como llamada la obligaria a recalcularse por
-- fila).
--
-- El bloque recorre TODAS las politicas de `public` y las recrea con la
-- expresion transformada, respetando comando, permisividad y roles.
-- =====================================================================

do $mig$
declare
  rec record;
  q text;
  wc text;
  roles_txt text;
begin
  for rec in
    select
      c.relname            as tbl,
      p.polname            as name,
      p.polpermissive      as permissive,
      p.polcmd             as cmd,
      p.polroles           as roles,
      pg_get_expr(p.polqual, p.polrelid)       as qual,
      pg_get_expr(p.polwithcheck, p.polrelid)  as withcheck
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
  loop
    q  := rec.qual;
    wc := rec.withcheck;

    if q is not null then
      q := regexp_replace(q, 'can_access_branch\(([^()]*)\)', '(has_global_scope() or (\1) = current_branch_id())', 'g');
      q := regexp_replace(q, 'has_global_scope\(\)', '(select has_global_scope())', 'g');
      q := regexp_replace(q, 'current_branch_id\(\)', '(select current_branch_id())', 'g');
      q := regexp_replace(q, 'has_permission\(([^()]*)\)', '(select has_permission(\1))', 'g');
      q := regexp_replace(q, 'auth\.uid\(\)', '(select auth.uid())', 'g');
    end if;

    if wc is not null then
      wc := regexp_replace(wc, 'can_access_branch\(([^()]*)\)', '(has_global_scope() or (\1) = current_branch_id())', 'g');
      wc := regexp_replace(wc, 'has_global_scope\(\)', '(select has_global_scope())', 'g');
      wc := regexp_replace(wc, 'current_branch_id\(\)', '(select current_branch_id())', 'g');
      wc := regexp_replace(wc, 'has_permission\(([^()]*)\)', '(select has_permission(\1))', 'g');
      wc := regexp_replace(wc, 'auth\.uid\(\)', '(select auth.uid())', 'g');
    end if;

    select string_agg(case when r = 0 then 'public' else quote_ident(pr.rolname) end, ', ')
      into roles_txt
    from unnest(rec.roles) as r
    left join pg_roles pr on pr.oid = r;
    if roles_txt is null then
      roles_txt := 'public';
    end if;

    execute format('drop policy if exists %I on public.%I', rec.name, rec.tbl);
    execute format(
      'create policy %I on public.%I as %s for %s to %s%s%s',
      rec.name,
      rec.tbl,
      case when rec.permissive then 'permissive' else 'restrictive' end,
      case rec.cmd when '*' then 'all' when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update' when 'd' then 'delete' end,
      roles_txt,
      case when q  is not null then ' using ('    || q  || ')' else '' end,
      case when wc is not null then ' with check (' || wc || ')' else '' end
    );
  end loop;
end
$mig$;

comment on function public.dataset_load() is
  'Dataset completo (todas las tablas visibles para la sesion) en un solo jsonb. Colapsa las 17 peticiones de cada recarga en una.';