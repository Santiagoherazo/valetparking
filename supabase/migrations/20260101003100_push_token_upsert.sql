-- ============================================================================
-- 31. Registro de push tokens de forma atomica y segura
--
-- El cliente hacia delete-then-insert por token para mover el token de una
-- cuenta a otra (mismo navegador/dispositivo), pero la politica RLS de
-- `push_tokens` solo permite borrar filas propias (`user_id = auth.uid()`):
-- realinear un token que pertenecia a otra cuenta fallaba en el unique.
--
-- Se reemplaza por una funcion `security definer` que valida que el llamador
-- solo registre SU token (p_user_id = auth.uid()) y resuelve el duplicado con
-- un upsert atomico, sin necesidad de deletar ni de ampliar las politicas.
-- ============================================================================

create or replace function public.register_push_token(
  p_user_id    uuid,
  p_token      text,
  p_platform   text default 'web',
  p_user_agent text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_token text := btrim(coalesce(p_token, ''));
begin
  if p_user_id is distinct from auth.uid() then
    raise exception 'No puedes registrar un token de notificacion para otro usuario';
  end if;
  if v_token = '' then
    raise exception 'Token de notificacion vacio';
  end if;

  insert into public.push_tokens (user_id, token, platform, user_agent)
  values (p_user_id, v_token, coalesce(p_platform, 'web'), p_user_agent)
  on conflict (token) do update
    set user_id    = excluded.user_id,
        platform   = excluded.platform,
        user_agent = excluded.user_agent,
        updated_at = now();
end;
$$;

comment on function public.register_push_token(uuid, text, text, text) is
  'Registra el token FCM del dispositivo para el usuario actual. Si el token ya existia (otra cuenta en el mismo navegador), se realinea sin romper el unique.';

revoke execute on function public.register_push_token(uuid, text, text, text) from public, anon;
grant execute on function public.register_push_token(uuid, text, text, text) to authenticated;