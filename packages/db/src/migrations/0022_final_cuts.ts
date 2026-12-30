import { type Kysely, sql } from 'kysely';

/**
 * 成片：每一集的裁切、字幕和音乐，以及主人上传的背景音乐。
 *
 * 没有改过的集没有 final_cuts 这一行，读出来是默认的设置，版本是 1；第一次保存写进来时版本是 2。
 * music_id 从设置里算出来，只用来加外键：正在用的音乐删不掉，也不会用到别的作品的。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table musics (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null references works (id),
      name text not null check (name <> ''),
      media_id uuid not null unique,
      created_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      unique (work_id, id),
      foreign key (work_id, media_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`
    create table final_cuts (
      episode_id uuid primary key,
      work_id uuid not null,
      settings jsonb not null check (jsonb_typeof(settings) = 'object'),
      music_id uuid generated always as ((settings -> 'music' ->> 'musicId')::uuid) stored,
      version integer not null check (version > 1),
      save_id uuid not null,
      updated_at timestamptz not null default now(),
      foreign key (work_id, episode_id) references episodes (work_id, id) on delete cascade,
      foreign key (work_id, music_id) references musics (work_id, id)
    )`.execute(db);
  await sql`create index final_cuts_music on final_cuts (music_id)`.execute(db);
  await sql`
    select watch_changes('musics'::regclass, 'final',
      'select work_id as work, null as episode from changed')`.execute(db);
  await sql`
    select watch_changes('final_cuts'::regclass, 'final',
      'select work_id as work, episode_id as episode from changed')`.execute(db);
}
