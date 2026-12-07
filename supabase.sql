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
