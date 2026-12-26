-- KIDZ STUDIO — core schema.
--
-- Scope: personal projects only. There is deliberately no feed, no follows and
-- no social graph — the app is a single-user DAW.
--
-- Everything is owned by auth.users; every table is protected by row level
-- security so one account can never read another account's work.

-- ---------------------------------------------------------------------------
-- Projects
-- ---------------------------------------------------------------------------

create table if not exists public.projects (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references auth.users (id) on delete cascade,
  title         text not null check (char_length(btrim(title)) between 1 and 120),
  -- The whole project document (see serializeProject in @kidz/core).
  -- Kept as JSONB so the schema does not need to change every time a feature
  -- adds a field to the project model.
  data          jsonb not null default '{}'::jsonb,
  bpm           integer not null default 140 check (bpm between 20 and 400),
  key_root      integer not null default 0 check (key_root between 0 and 11),
  key_scale     text not null default 'major',
  -- Denormalised for the project list: a project without any notes is worth
  -- showing in a different colour.
  track_count   integer not null default 0,
  pattern_count integer not null default 0,
  note_count    integer not null default 0,
  duration_seconds numeric(10,2) not null default 0,
  archived      boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists projects_owner_updated_idx
  on public.projects (owner_id, updated_at desc);
create index if not exists projects_owner_archived_idx
  on public.projects (owner_id, archived);

-- ---------------------------------------------------------------------------
-- Revisions — a rolling save history so a bad session can be undone.
-- ---------------------------------------------------------------------------

create table if not exists public.project_revisions (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects (id) on delete cascade,
  owner_id    uuid not null references auth.users (id) on delete cascade,
  label       text,
  data        jsonb not null,
  created_at  timestamptz not null default now()
);

create index if not exists project_revisions_project_idx
  on public.project_revisions (project_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Audio assets — recorded takes, exported bounces, vocal samples.
--
-- Only metadata lives here; the bytes live in the `assets` storage bucket.
-- ---------------------------------------------------------------------------

create table if not exists public.assets (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users (id) on delete cascade,
  project_id   uuid references public.projects (id) on delete set null,
  kind         text not null check (kind in ('recording', 'bounce', 'sample', 'vocal')),
  name         text not null check (char_length(btrim(name)) between 1 and 160),
  storage_path text not null,
  mime_type    text not null default 'audio/wav',
  bytes        bigint not null default 0 check (bytes >= 0),
  duration_seconds numeric(10,2) not null default 0,
  sample_rate  integer check (sample_rate is null or sample_rate between 8000 and 384000),
  created_at   timestamptz not null default now()
);

create index if not exists assets_owner_idx on public.assets (owner_id, created_at desc);
create index if not exists assets_project_idx on public.assets (project_id);
create unique index if not exists assets_owner_path_idx on public.assets (owner_id, storage_path);

-- ---------------------------------------------------------------------------
-- Profiles — display name and preferences that follow the account.
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text check (display_name is null or char_length(btrim(display_name)) between 1 and 60),
  theme        text not null default 'underground',
  default_bpm  integer not null default 140 check (default_bpm between 20 and 400),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Plugin presets — saved knob settings for any plugin, usable across projects.
-- ---------------------------------------------------------------------------

create table if not exists public.plugin_presets (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users (id) on delete cascade,
  plugin_id   text not null,
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  params      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  unique (owner_id, plugin_id, name)
);

create index if not exists plugin_presets_owner_plugin_idx
  on public.plugin_presets (owner_id, plugin_id);

-- ---------------------------------------------------------------------------
-- Triggers: keep the denormalised counters and updated_at honest.
-- ---------------------------------------------------------------------------

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists projects_touch on public.projects;
create trigger projects_touch
  before update on public.projects
  for each row execute function public.touch_updated_at();

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.touch_updated_at();

-- Create a profile row the moment an account exists.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, nullif(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.projects         enable row level security;
alter table public.project_revisions enable row level security;
alter table public.assets           enable row level security;
alter table public.profiles         enable row level security;
alter table public.plugin_presets   enable row level security;

-- Projects
drop policy if exists "projects are owner scoped" on public.projects;
create policy "projects are owner scoped"
  on public.projects for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- Revisions
drop policy if exists "revisions are owner scoped" on public.project_revisions;
create policy "revisions are owner scoped"
  on public.project_revisions for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- Assets
drop policy if exists "assets are owner scoped" on public.assets;
create policy "assets are owner scoped"
  on public.assets for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- Profiles: only your own row is ever visible.
drop policy if exists "profiles are owner scoped" on public.profiles;
create policy "profiles are owner scoped"
  on public.profiles for all
  using (id = auth.uid())
  with check (id = auth.uid());

-- Plugin presets
drop policy if exists "presets are owner scoped" on public.plugin_presets;
create policy "presets are owner scoped"
  on public.plugin_presets for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Storage: one bucket for audio, folder-per-user, enforced by path prefix.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'assets',
  'assets',
  false,
  52428800, -- 50 MB per object
  array['audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Every object path must start with the owner's uid: assets/<uid>/...
drop policy if exists "assets bucket is owner scoped (read)" on storage.objects;
create policy "assets bucket is owner scoped (read)"
  on storage.objects for select
  using (
    bucket_id = 'assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "assets bucket is owner scoped (write)" on storage.objects;
create policy "assets bucket is owner scoped (write)"
  on storage.objects for insert
  with check (
    bucket_id = 'assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "assets bucket is owner scoped (update)" on storage.objects;
create policy "assets bucket is owner scoped (update)"
  on storage.objects for update
  using (
    bucket_id = 'assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "assets bucket is owner scoped (delete)" on storage.objects;
create policy "assets bucket is owner scoped (delete)"
  on storage.objects for delete
  using (
    bucket_id = 'assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ---------------------------------------------------------------------------
-- Housekeeping helper: trim each project's revision history to the newest 25.
-- Callable from the client after a save; security definer so it can see all
-- rows of the caller's own projects.
-- ---------------------------------------------------------------------------

create or replace function public.trim_project_revisions(p_project_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  removed integer;
begin
  delete from public.project_revisions
  where project_id = p_project_id
    and owner_id = auth.uid()
    and id not in (
      select id from public.project_revisions
      where project_id = p_project_id
      order by created_at desc
      limit 25
    );
  get diagnostics removed = row_count;
  return removed;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants. RLS is the boundary; these just let the roles reach the tables.
-- ---------------------------------------------------------------------------

grant usage on schema public to anon, authenticated;

grant select, insert, update, delete
  on public.projects, public.project_revisions, public.assets, public.profiles, public.plugin_presets
  to authenticated;

grant execute on function public.trim_project_revisions(uuid) to authenticated;
