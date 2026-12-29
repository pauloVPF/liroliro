-- liroliro 1.3.0 — gerenciar pessoas/convites do cofre.
-- Requer a 001_multiusuario.sql já executada. Pode ser executado de novo sem problema.
-- Supabase → SQL Editor → New query → cole tudo → Run.
-- (O Supabase pode avisar "destructive operations"/RLS: é esperado; escolha "Run without RLS",
--  o próprio script ativa o RLS da tabela nova.)

begin;

-- 1) Convites ativos do cofre (só para o dono). O id é o hash do código, nunca o código.
create or replace function public.liroliro_list_invites()
returns table (id text, created_at timestamptz, expires_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v bigint;
begin
  select m.vault_id into v from public.liroliro_members m where m.user_id = (select auth.uid()) and m.role = 'owner';
  if v is null then raise exception 'not_owner' using errcode = '42501'; end if;
  return query
    select i.code_hash, i.created_at, i.expires_at from public.liroliro_invites i
     where i.vault_id = v and i.used_at is null and i.expires_at > now()
     order by i.created_at;
end $$;

-- 2) Cancelar um convite ainda não usado.
create or replace function public.liroliro_revoke_invite(p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare v bigint;
begin
  select m.vault_id into v from public.liroliro_members m where m.user_id = (select auth.uid()) and m.role = 'owner';
  if v is null then raise exception 'not_owner' using errcode = '42501'; end if;
  delete from public.liroliro_invites where vault_id = v and code_hash = p_id and used_at is null;
  if not found then raise exception 'invite_not_found' using errcode = '22023'; end if;
end $$;

-- 3) Remover uma pessoa do cofre (o dono não remove a si mesmo).
create or replace function public.liroliro_remove_member(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); v bigint;
begin
  select m.vault_id into v from public.liroliro_members m where m.user_id = uid and m.role = 'owner';
  if v is null then raise exception 'not_owner' using errcode = '42501'; end if;
  if p_user_id is null or p_user_id = uid then raise exception 'cannot_remove_self' using errcode = '22023'; end if;
  perform 1 from public.liroliro_vault where id = v for update;
  delete from public.liroliro_members where user_id = p_user_id and vault_id = v;
  if not found then raise exception 'member_not_found' using errcode = '22023'; end if;
end $$;

-- 4) Permissões
revoke all on function public.liroliro_list_invites(), public.liroliro_revoke_invite(text),
  public.liroliro_remove_member(uuid)
  from public, anon, authenticated;
grant execute on function public.liroliro_list_invites(), public.liroliro_revoke_invite(text),
  public.liroliro_remove_member(uuid) to authenticated;

do $$ begin raise notice 'liroliro: 002 concluída.'; end $$;
commit;
