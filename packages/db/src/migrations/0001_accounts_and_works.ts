import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table users (
      id uuid primary key default uuidv7(),
      username text not null unique check (username = lower(username)),
      password_hash text not null,
      role text not null check (role in ('admin', 'member')),
      disabled_at timestamptz,
      created_at timestamptz not null default now()
    )`.execute(db);

  await sql`
    create table sessions (
      id text primary key,
      user_id uuid not null references users (id) on delete cascade,
      data jsonb not null,
      expires_at timestamptz not null
    )`.execute(db);
  await sql`create index sessions_user_id on sessions (user_id)`.execute(db);
  await sql`create index sessions_expires_at on sessions (expires_at)`.execute(db);

  await sql`
    create table sign_in_attempts (
      key varchar(255) primary key,
      points integer not null default 0,
      expire bigint
    )`.execute(db);

  await sql`
    create table works (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      name text not null check (name <> ''),
      aspect_ratio text not null check (aspect_ratio in ('16:9', '9:16')),
      style_type text not null check (style_type in ('anime', 'realistic')),
      style_description text not null,
      budget_limit_cents integer check (budget_limit_cents >= 0),
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`.execute(db);
}
