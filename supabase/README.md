# Supabase

Backend for KIDZ STUDIO. This is a single-user DAW, so the schema is built
around one idea: **everything belongs to exactly one account, and the database
enforces that** — not the app.

## Project

| | |
|---|---|
| Ref | `jhpxpaqseiiadedkvyts` |
| Region | `sa-east-1` (São Paulo) |
| Postgres | 17 |
| App config | `apps/mobile/src/supabase/config.ts` |

The app ships the **publishable** key only. It is public by design: it can do
nothing that row level security does not allow. The secret/service-role key is
never in the client.

## Tables

| Table | Purpose |
|---|---|
| `projects` | One row per song. The whole project document is a JSONB `data` column, plus denormalised counters (`track_count`, `note_count`, `duration_seconds`) so the project list can show real numbers without downloading every document. |
| `project_revisions` | Rolling save history. `trim_project_revisions()` keeps the newest 25 per project. |
| `assets` | Metadata for recorded takes, bounces and vocal samples. The bytes live in the `assets` storage bucket, not here. |
| `profiles` | Display name, theme, default BPM. Created automatically by the `on_auth_user_created` trigger. |
| `plugin_presets` | Saved knob settings per plugin, reusable across projects. |

All five tables have RLS enabled with an owner-scoped policy on every command.
`owner_id` defaults to `auth.uid()`, so the client never supplies it and cannot
set it to someone else's id — the `WITH CHECK` clause rejects that.

## Storage

One private bucket, `assets`, 50 MB per object, audio MIME types only.

Object paths are `<uid>/<projectId or 'loose'>/<timestamp>-<name>.wav`. The
bucket policy requires the first path segment to equal the caller's uid, so a
mistyped path is rejected by the database rather than silently misplaced.

## Functions

### `delete-account`

The only operation that cannot run in the app: removing an `auth.users` row
needs the service role. It verifies the caller's own JWT, deletes their storage
objects, then deletes the user — the foreign keys cascade to every table.

It is dependency free on purpose. Deploying through the API does not resolve
remote module imports, and a `jsr:` or `esm.sh` import makes the function fail
to boot with `BOOT_ERROR`. Everything goes through `fetch`.

Two behaviours worth knowing, both learned the hard way and commented in the
source:

- there is **no batch-delete route** on the storage API (`DELETE
  /storage/v1/objects/<bucket>` returns 404), so objects are removed one at a
  time;
- the storage `DELETE` must **not** send `Content-Type: application/json`.
  Fastify rejects a bodyless request that declares a JSON body with a 400.

### `trim_project_revisions(project_id)`

`security definer`, callable by the owner, deletes all but the newest 25
revisions of a project.

## Applying the schema

The migrations in `migrations/` were applied through the Supabase API, which
records them in the project's migration history:

1. `kidz_studio_core` — tables, RLS, policies, triggers, bucket, grants.
2. `drop_unused_key_columns` — removed `key_root`/`key_scale`, which the project
   model in `@kidz/core` has no field for.
3. `default_owner_id_from_session` — `owner_id` now defaults to `auth.uid()`.

To work locally instead, `supabase start` then `supabase db reset` will pick up
`config.toml` and the migrations directory.

## Verified behaviour

Checked against the live project:

- sign up creates the account and the profile row via the trigger;
- a signed-in user can create, read, update and delete only their own rows;
- a second account sees `[]` for the first account's projects;
- an anonymous request sees `[]`;
- uploading to `<own-uid>/...` succeeds; uploading to someone else's path
  returns 403;
- `delete-account` removes the storage objects, then every row, then the user.

One caveat: deleting a user by any route other than `delete-account` (for
example straight from the dashboard) leaves their storage objects behind,
because nothing cascades to the bucket. The function is the supported path.
