-- ============================================================================
-- 40. Separacion: customers (sin acceso) vs users (staff con auth)
--
-- Objetivo: tabla dedicada `customers` con su propio historial. Los clientes
-- dejan de vivir en `users`. Solo los roles operativos (ADMIN/VALET/BANCO/KEY)
-- pueden tener `auth_user_id` y cuenta de acceso.
-- ============================================================================
begin;

-- 1) Crear tabla customers
create table if not exists public.customers (
  id              uuid primary key default extensions.gen_random_uuid(),
  branch_id       uuid references public.branches(id) on delete set null,
  name            text not null,
  last_name       text not null,
  document_type   public.document_type,
  document_number text,
  email           text not null,
  phone           text not null,
  status          public.user_status not null default 'ACTIVE',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  constraint customers_document_unique unique (document_type, document_number),
  constraint customers_phone_unique unique (phone),
  constraint customers_email_unique unique (email),
  constraint customers_not_deleted check (deleted_at is null or deleted_at <= updated_at)
);

comment on table public.customers is 'Clientes sin cuenta de acceso. Registro histórico.';
create index if not exists customers_branch_idx on public.customers (branch_id) where deleted_at is null;
create index if not exists customers_phone_idx on public.customers (phone);
create index if not exists customers_created_idx on public.customers (created_at);

-- 2) Copiar clientes actuales desde users (aquellos que sean CUSTOMER o CLIENT)
insert into public.customers (id, branch_id, name, last_name, document_type, document_number, email, phone, status, created_at, updated_at)
select u.id, u.branch_id, u.name, u.last_name, u.document_type, u.document_number, coalesce(u.email, 'cliente-'||u.id||'@valetparking.local'), coalesce(u.phone, 'sintel-'||substr(u.id::text,1,8)), u.status, u.created_at, u.updated_at
from public.users u
join public.roles r on r.id = u.role_id
where r.code in ('CUSTOMER', 'CLIENT')
  and not exists (select 1 from public.customers c where c.id = u.id);

-- 3) Añadir customer_id a tablas referenciadas
alter table public.vehicles add column if not exists customer_id uuid;
alter table public.orders add column if not exists customer_id uuid;
alter table public.ratings add column if not exists customer_id uuid;

-- 4) Migrar referencias
update public.vehicles set customer_id = user_id where customer_id is null and user_id is not null;
update public.orders set customer_id = user_id where customer_id is null and user_id is not null;
update public.ratings set customer_id = user_id where customer_id is null and user_id is not null;

-- 5) FKs
do $$
begin
  begin alter table public.vehicles add constraint vehicles_customer_fkey foreign key (customer_id) references public.customers(id) on delete restrict; exception when duplicate_object then null; end;
  begin alter table public.orders add constraint orders_customer_fkey foreign key (customer_id) references public.customers(id) on delete restrict; exception when duplicate_object then null; end;
  begin alter table public.ratings add constraint ratings_customer_fkey foreign key (customer_id) references public.customers(id) on delete restrict; exception when duplicate_object then null; end;
end;
$$;

-- 6) Quitar columnas user_id
drop policy if exists vehicles_select on public.vehicles;
drop policy if exists vehicles_insert on public.vehicles;
drop policy if exists vehicles_update on public.vehicles;
drop policy if exists vehicles_delete on public.vehicles;
alter table public.vehicles drop constraint if exists vehicles_user_id_fkey;
alter table public.vehicles drop column if exists user_id;


-- 7) Eliminar rol CUSTOMER/CLIENT
delete from public.role_permissions where role_id in (select id from public.roles where code in ('CUSTOMER', 'CLIENT'));
-- no eliminamos usuarios CUSTOMER/CLIENT: ya fueron copiados a customers;
-- roles CUSTOMER/CLIENT kept if still referenced

-- 8) Constraint roles
-- CUSTOMER/CLIENT se conservan en la lista aunque ya no se usen para acceso:
-- la migracion 00300 los inserta como filas reales y aqui solo se borran sus
-- permisos, asi que una base creada desde cero fallaria al validar la constraint.
alter table public.roles drop constraint if exists roles_code_check;
alter table public.roles add constraint roles_code_check check (code in ('ADMIN','VALET','DRIVER','CASHIER','SUPERVISOR','KEY','BANCO','CUSTOMER','CLIENT'));

-- 9) Trigger
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role_id    uuid;
  v_role_code  text;
  v_name       text;
  v_last_name  text;
  v_doc_type   public.document_type;
  v_doc_number text;
begin
  v_role_id := nullif(new.raw_user_meta_data ->> 'role_id', '')::uuid;
  if v_role_id is null then
    v_role_code := upper(coalesce(nullif(new.raw_user_meta_data ->> 'role_code', ''), ''));
    select id into v_role_id from public.roles where code = v_role_code and code in ('ADMIN','VALET','BANCO','KEY','SUPERVISOR','CASHIER','DRIVER');
  end if;
  if v_role_id is null then
    raise exception 'No se puede crear una cuenta: se requiere un rol de staff (ADMIN, VALET, BANCO, KEY)';
  end if;
  select code into v_role_code from public.roles where id = v_role_id;
  if v_role_code not in ('ADMIN','VALET','BANCO','KEY','SUPERVISOR','CASHIER','DRIVER') then
    raise exception 'Solo el staff puede tener una cuenta de acceso';
  end if;
  v_name := coalesce(new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1));
  v_last_name := coalesce(new.raw_user_meta_data ->> 'last_name', '');
  v_doc_number := new.raw_user_meta_data ->> 'document_number';
  if v_doc_number is not null and v_doc_number <> '' then
    begin
      v_doc_type := coalesce(nullif(new.raw_user_meta_data ->> 'document_type', ''), 'CC')::public.document_type;
    exception when others then v_doc_type := 'OTHER'; end;
  end if;
  insert into public.users (id, auth_user_id, role_id, name, last_name, document_type, document_number, email, phone)
  values (new.id, new.id, v_role_id, v_name, v_last_name, v_doc_type, nullif(v_doc_number, ''), new.email, new.raw_user_meta_data ->> 'phone')
  on conflict (id) do update set auth_user_id = excluded.auth_user_id;
  return new;
end;
$$;

-- 10) Políticas customers

drop policy if exists customers_select on public.customers;
drop policy if exists customers_write on public.customers;
drop policy if exists customers_update on public.customers;

create policy customers_select on public.customers for select to authenticated
  using (public.has_permission('customers.view') or public.has_permission('orders.view'));

create policy customers_write on public.customers for insert to authenticated
  with check (public.has_permission('customers.manage') or public.has_permission('orders.create'));

create policy customers_update on public.customers for update to authenticated
  using (public.has_permission('customers.manage'))
  with check (public.has_permission('customers.manage'));

drop policy if exists vehicles_select on public.vehicles;
create policy vehicles_select on public.vehicles for select to authenticated
  using (public.has_permission('customers.view'));

drop policy if exists vehicles_insert on public.vehicles;
create policy vehicles_insert on public.vehicles for insert to authenticated
  with check (public.has_permission('customers.manage') or public.has_permission('orders.create'));

drop policy if exists vehicles_update on public.vehicles;
create policy vehicles_update on public.vehicles for update to authenticated
  using (public.has_permission('customers.manage'))
  with check (public.has_permission('customers.manage'));

drop policy if exists orders_select on public.orders;
create policy orders_select on public.orders for select to authenticated
  using (public.can_access_branch(branch_id) or public.has_permission('orders.view'));

drop policy if exists orders_insert on public.orders;
create policy orders_insert on public.orders for insert to authenticated
  with check (public.has_permission('orders.create'));

drop policy if exists orders_update on public.orders;
create policy orders_update on public.orders for update to authenticated
  using (public.has_permission('orders.manage'))
  with check (public.has_permission('orders.manage'));

drop policy if exists ratings_select on public.ratings;
create policy ratings_select on public.ratings for select to authenticated
  using (public.has_permission('orders.view'));

drop policy if exists ratings_insert on public.ratings;
create policy ratings_insert on public.ratings for insert to authenticated
  with check (public.has_permission('orders.create'));

commit;
