-- Notas: tabela e regras para login e sincronização.
-- Cole tudo no Supabase em SQL Editor → New query → Run.

create table if not exists public.notas_docs (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null,
  data jsonb,
  updated bigint not null,
  deleted boolean not null default false,
  primary key (user_id, id)
);

alter table public.notas_docs enable row level security;

-- cada pessoa só enxerga e altera as próprias notas
drop policy if exists "notas: ler as minhas" on public.notas_docs;
drop policy if exists "notas: criar as minhas" on public.notas_docs;
drop policy if exists "notas: alterar as minhas" on public.notas_docs;
drop policy if exists "notas: apagar as minhas" on public.notas_docs;
create policy "notas: ler as minhas" on public.notas_docs for select using (auth.uid() = user_id);
create policy "notas: criar as minhas" on public.notas_docs for insert with check (auth.uid() = user_id);
create policy "notas: alterar as minhas" on public.notas_docs for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "notas: apagar as minhas" on public.notas_docs for delete using (auth.uid() = user_id);

-- fotos: bucket privado, uma pasta por pessoa
insert into storage.buckets (id, name, public) values ('notas', 'notas', false)
on conflict (id) do nothing;

drop policy if exists "notas: fotos da pessoa" on storage.objects;
create policy "notas: fotos da pessoa" on storage.objects for all
  using (bucket_id = 'notas' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'notas' and (storage.foldername(name))[1] = auth.uid()::text);

-- ============ lembretes com notificação ============
-- lembretes futuros (o app mantém esta lista; o servidor envia na hora)
create table if not exists public.notas_reminders (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null,
  page_id text,
  title text,
  body text,
  at timestamptz not null,
  sent boolean not null default false,
  primary key (user_id, id)
);
create index if not exists notas_reminders_pendentes on public.notas_reminders (at) where not sent;
alter table public.notas_reminders enable row level security;
drop policy if exists "lembretes: ler os meus" on public.notas_reminders;
drop policy if exists "lembretes: criar os meus" on public.notas_reminders;
drop policy if exists "lembretes: alterar os meus" on public.notas_reminders;
drop policy if exists "lembretes: apagar os meus" on public.notas_reminders;
create policy "lembretes: ler os meus" on public.notas_reminders for select using (auth.uid() = user_id);
create policy "lembretes: criar os meus" on public.notas_reminders for insert with check (auth.uid() = user_id);
create policy "lembretes: alterar os meus" on public.notas_reminders for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "lembretes: apagar os meus" on public.notas_reminders for delete using (auth.uid() = user_id);

-- aparelhos que recebem notificações
create table if not exists public.notas_push_subs (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  keys jsonb not null,
  ua text,
  created_at timestamptz not null default now()
);
alter table public.notas_push_subs enable row level security;
drop policy if exists "push: ler os meus" on public.notas_push_subs;
drop policy if exists "push: criar os meus" on public.notas_push_subs;
drop policy if exists "push: alterar os meus" on public.notas_push_subs;
drop policy if exists "push: apagar os meus" on public.notas_push_subs;
create policy "push: ler os meus" on public.notas_push_subs for select using (auth.uid() = user_id);
create policy "push: criar os meus" on public.notas_push_subs for insert with check (auth.uid() = user_id);
create policy "push: alterar os meus" on public.notas_push_subs for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "push: apagar os meus" on public.notas_push_subs for delete using (auth.uid() = user_id);

-- chaves do servidor de notificações (criadas pela função; sem políticas = ninguém do app lê)
create table if not exists public.notas_push_keys (
  id int primary key,
  public_key text not null,
  private_key text not null,
  subject text
);
alter table public.notas_push_keys enable row level security;
