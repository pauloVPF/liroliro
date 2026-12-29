-- liroliro 1.2.0 — multiusuário: cada conta/família tem o próprio cofre.
--
-- O QUE FAZ
--   • Mantém o cofre atual (id 1) intacto e os membros atuais nele, como donos.
--   • Novas contas criam o próprio cofre (liroliro_create_vault) ou entram num
--     cofre existente com um convite de uso único (liroliro_create_invite / liroliro_join_vault).
--   • Cada conta só enxerga o próprio cofre e as pessoas desse cofre (RLS).
--   • Gravações continuam só pela função liroliro_save_vault, com controle de revisão.
--   • Recria a política do backup diário ("Backup read encrypted vault") exatamente como estava.
--
-- COMO RODAR
--   1. Baixe um backup do cofre pelo app (Backup).
--   2. Supabase → SQL Editor → cole este arquivo inteiro → Run.
--   Tudo roda numa única transação: se qualquer checagem falhar, NADA é alterado.
--   Pode ser executado de novo sem problema.

begin;

-- 0) Retrato do estado atual para conferir no fim que nada dos dados mudou.
create temporary table _liroliro_antes on commit drop as
  select id::bigint as id, revision::bigint as revision, md5(coalesce(payload::text, '')) as hash
    from public.liroliro_vault;
-- Só os membros do cofre 1 (no esquema antigo ainda não existe vault_id: to_jsonb evita erro).
create temporary table _liroliro_membros_antes on commit drop as
  select m.user_id, m.display_name from public.liroliro_members m
   where coalesce(to_jsonb(m) ->> 'vault_id', '1') = '1';
-- O limite novo por cofre é 5 MB: não migra se o cofre atual já passar disso.
do $$
begin
  if exists (select 1 from public.liroliro_vault where octet_length(coalesce(payload::text, '')) > 5242880) then
    raise exception 'ABORTADO: um cofre existente passa de 5 MB. Fale com o mantenedor antes de migrar.';
  end if;
end $$;
create temporary table _liroliro_backup_policy on commit drop as
  select qual from pg_policies
   where schemaname = 'public' and tablename = 'liroliro_vault' and policyname = 'Backup read encrypted vault';

-- 1) Remove políticas antigas (são recriadas no passo 7).
do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies
            where schemaname = 'public' and tablename in ('liroliro_vault', 'liroliro_members')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- 2) Remove as funções antigas (qualquer assinatura). As novas são criadas no passo 6.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public'
              and p.proname in ('liroliro_save_vault', 'liroliro_my_vault', 'liroliro_create_vault',
                                'liroliro_create_invite', 'liroliro_join_vault')
  loop
    execute 'drop function ' || f.sig;
  end loop;
end $$;

-- 3) Remove travas do modo "um cofre só": checks (ex.: id = 1, nomes fixos) e
--    unicidades antigas (ex.: nome único no sistema todo). As corretas voltam abaixo.
do $$
declare c record;
begin
  for c in select conname, conrelid::regclass as tbl from pg_constraint
            where conrelid in ('public.liroliro_vault'::regclass, 'public.liroliro_members'::regclass)
              and contype in ('c', 'u')
  loop
    execute format('alter table %s drop constraint %I', c.tbl, c.conname);
  end loop;
  for c in select i.indexrelid::regclass as idx from pg_index i
            where i.indrelid = 'public.liroliro_members'::regclass and i.indisunique and not i.indisprimary
              and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid)
  loop
    execute 'drop index ' || c.idx;
  end loop;
end $$;

-- 4) Cofre: id sequencial bigint (o cofre atual continua sendo o 1).
do $$
declare t text; d text; ident text;
begin
  select data_type, column_default, is_identity into t, d, ident
    from information_schema.columns
   where table_schema = 'public' and table_name = 'liroliro_vault' and column_name = 'id';
  if t <> 'bigint' then
    execute 'alter table public.liroliro_vault alter column id type bigint';
  end if;
  if ident <> 'YES' and coalesce(d, '') not like 'nextval(%' then
    execute 'alter table public.liroliro_vault alter column id drop default';
    execute 'create sequence if not exists public.liroliro_vault_id_seq as bigint owned by public.liroliro_vault.id';
    perform setval('public.liroliro_vault_id_seq', greatest(coalesce((select max(id) from public.liroliro_vault), 0), 1));
    execute 'alter table public.liroliro_vault alter column id set default nextval(''public.liroliro_vault_id_seq'')';
  end if;
  -- Garante que o próximo cofre não reutilize um id existente (ex.: id 1 inserido manualmente).
  perform setval(pg_get_serial_sequence('public.liroliro_vault', 'id'),
                 greatest(coalesce((select max(id) from public.liroliro_vault), 0), 1));
end $$;
alter table public.liroliro_vault add column if not exists created_at timestamptz not null default now();
alter table public.liroliro_vault add constraint liroliro_vault_revision_ok check (revision >= 0);

-- 5) Membros: cofre de cada um e papel (dono pode convidar).
alter table public.liroliro_members add column if not exists vault_id bigint;
alter table public.liroliro_members add column if not exists role text;
alter table public.liroliro_members add column if not exists created_at timestamptz not null default now();
update public.liroliro_members set vault_id = 1 where vault_id is null;
update public.liroliro_members set role = 'owner' where role is null;
alter table public.liroliro_members
  alter column vault_id set not null,
  alter column role set not null,
  alter column role set default 'member';
alter table public.liroliro_members drop constraint if exists liroliro_members_vault_fk;
alter table public.liroliro_members add constraint liroliro_members_vault_fk
  foreign key (vault_id) references public.liroliro_vault (id) on delete cascade;
alter table public.liroliro_members add constraint liroliro_members_role_ok check (role in ('owner', 'member'));
alter table public.liroliro_members add constraint liroliro_members_name_ok
  check (char_length(btrim(display_name)) between 1 and 40);
create unique index if not exists liroliro_members_user_uidx on public.liroliro_members (user_id);
create index if not exists liroliro_members_vault_idx on public.liroliro_members (vault_id);

-- Convites: guardamos só o hash do código; acesso apenas pelas funções.
create table if not exists public.liroliro_invites (
  code_hash  text primary key,
  vault_id   bigint not null references public.liroliro_vault (id) on delete cascade,
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by    uuid references auth.users (id) on delete set null,
  used_at    timestamptz
);
create index if not exists liroliro_invites_vault_idx on public.liroliro_invites (vault_id);

-- 6) Funções (security definer, search_path vazio).
create function public.liroliro_my_vault() returns bigint
language sql stable security definer set search_path = '' as $$
  select m.vault_id from public.liroliro_members m where m.user_id = (select auth.uid())
$$;

create function public.liroliro_save_vault(p_expected_revision bigint, p_payload jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v bigint := public.liroliro_my_vault();
  r bigint;
begin
  if v is null then raise exception 'not_member' using errcode = '42501'; end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or (p_payload ->> 'v') is distinct from '1' then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;
  if octet_length(p_payload::text) > 5242880 then raise exception 'payload_too_large' using errcode = '22023'; end if;
  update public.liroliro_vault
     set payload = p_payload, revision = revision + 1, updated_at = now(), updated_by = (select auth.uid())
   where id = v and revision = p_expected_revision
  returning revision into r;
  if r is null then raise exception 'revision_conflict'; end if;
  return r;
end $$;

create function public.liroliro_create_vault(p_display_name text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  n text := btrim(coalesce(p_display_name, ''));
  v bigint;
begin
  if uid is null or coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if char_length(n) not between 1 and 40 then raise exception 'invalid_name' using errcode = '22023'; end if;
  if exists (select 1 from public.liroliro_members where user_id = uid) then
    raise exception 'already_member' using errcode = '23505';
  end if;
  insert into public.liroliro_vault (payload, revision, updated_at, updated_by)
  values (null, 0, now(), uid) returning id into v;
  insert into public.liroliro_members (user_id, vault_id, display_name, role) values (uid, v, n, 'owner');
  return v;
end $$;

create function public.liroliro_create_invite() returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  v bigint;
  code text;
begin
  select m.vault_id into v from public.liroliro_members m where m.user_id = uid and m.role = 'owner';
  if v is null then raise exception 'not_owner' using errcode = '42501'; end if;
  perform 1 from public.liroliro_vault where id = v for update;
  if (select count(*) from public.liroliro_members where vault_id = v) >= 5 then raise exception 'vault_full'; end if;
  delete from public.liroliro_invites where vault_id = v and expires_at < now() - interval '30 days';
  if (select count(*) from public.liroliro_invites where vault_id = v and used_at is null and expires_at > now()) >= 5 then
    raise exception 'too_many_invites';
  end if;
  code := upper(substr(md5(gen_random_uuid()::text || clock_timestamp()::text), 1, 16));
  insert into public.liroliro_invites (code_hash, vault_id, created_by)
  values (encode(sha256(convert_to(code, 'UTF8')), 'hex'), v, uid);
  return substr(code, 1, 4) || '-' || substr(code, 5, 4) || '-' || substr(code, 9, 4) || '-' || substr(code, 13, 4);
end $$;

create function public.liroliro_join_vault(p_code text, p_display_name text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  n text := btrim(coalesce(p_display_name, ''));
  c text := upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g'));
  inv record;
begin
  if uid is null or coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if char_length(n) not between 1 and 40 then raise exception 'invalid_name' using errcode = '22023'; end if;
  if exists (select 1 from public.liroliro_members where user_id = uid) then
    raise exception 'already_member' using errcode = '23505';
  end if;
  select * into inv from public.liroliro_invites i
   where i.code_hash = encode(sha256(convert_to(c, 'UTF8')), 'hex') and i.used_at is null and i.expires_at > now()
   for update;
  if not found then raise exception 'invalid_invite' using errcode = '22023'; end if;
  -- Trava o cofre para que entradas simultâneas não passem do limite de pessoas.
  perform 1 from public.liroliro_vault where id = inv.vault_id for update;
  if (select count(*) from public.liroliro_members where vault_id = inv.vault_id) >= 5 then
    raise exception 'vault_full';
  end if;
  insert into public.liroliro_members (user_id, vault_id, display_name, role) values (uid, inv.vault_id, n, 'member');
  update public.liroliro_invites set used_by = uid, used_at = now() where code_hash = inv.code_hash;
  return inv.vault_id;
end $$;

-- 7) Permissões e RLS: leitura só do próprio cofre; escrita só pelas funções.
revoke all on function public.liroliro_my_vault(), public.liroliro_save_vault(bigint, jsonb),
  public.liroliro_create_vault(text), public.liroliro_create_invite(), public.liroliro_join_vault(text, text)
  from public, anon;
grant execute on function public.liroliro_my_vault(), public.liroliro_save_vault(bigint, jsonb),
  public.liroliro_create_vault(text), public.liroliro_create_invite(), public.liroliro_join_vault(text, text)
  to authenticated;

revoke all on public.liroliro_vault, public.liroliro_members, public.liroliro_invites from anon, authenticated;
grant select on public.liroliro_vault, public.liroliro_members to authenticated;
do $$
begin
  if to_regclass('public.liroliro_vault_id_seq') is not null then
    execute 'revoke all on sequence public.liroliro_vault_id_seq from anon, authenticated';
  end if;
end $$;

alter table public.liroliro_vault enable row level security;
alter table public.liroliro_members enable row level security;
alter table public.liroliro_invites enable row level security;

create policy "Membros leem o proprio cofre" on public.liroliro_vault
  for select to authenticated using (id = (select public.liroliro_my_vault()));
create policy "Membros veem quem usa o mesmo cofre" on public.liroliro_members
  for select to authenticated using (vault_id = (select public.liroliro_my_vault()));
do $$
declare q text := (select qual from _liroliro_backup_policy limit 1);
begin
  if q is not null then
    execute format('create policy "Backup read encrypted vault" on public.liroliro_vault for select to authenticated using (%s)', q);
  end if;
end $$;

-- 8) Conferência final: se algo não bater, a transação inteira é desfeita.
do $$
begin
  if exists (select 1 from _liroliro_antes a left join public.liroliro_vault v on v.id = a.id
              where v.id is null or v.revision::bigint <> a.revision or md5(coalesce(v.payload::text, '')) <> a.hash) then
    raise exception 'ABORTADO: o cofre existente mudou durante a migração.';
  end if;
  if exists (select 1 from _liroliro_membros_antes a left join public.liroliro_members m on m.user_id = a.user_id
              where m.user_id is null or m.vault_id <> 1 or m.display_name <> a.display_name) then
    raise exception 'ABORTADO: membro atual fora do cofre 1.';
  end if;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'liroliro_vault'
         and policyname = 'Backup read encrypted vault') <> (select count(*) from _liroliro_backup_policy) then
    raise exception 'ABORTADO: política do backup diário não foi recriada.';
  end if;
  raise notice 'liroliro: migração multiusuário concluída. Cofre 1 preservado.';
end $$;

commit;
