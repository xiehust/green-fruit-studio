import { type Kysely, sql } from 'kysely';

/**
 * 集、场、镜头和台词。id 永久不变，先后顺序只存在 position 里，所以调序不影响任何引用。
 * 外键不带 on delete，有下级内容或被引用的都删不掉。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 镜头编号从这里取，只增不减，所以删掉的编号不会再用。它变化时不改作品的 version。
  await sql`
    alter table works add column last_shot_number integer not null default 0`.execute(db);

  await sql`
    create table episodes (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null references works (id),
      position integer not null check (position > 0),
      title text not null,
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      unique (work_id, id),
      unique (work_id, position) deferrable initially deferred
    )`.execute(db);

  await sql`
    create table scenes (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null,
      episode_id uuid not null,
      location_id uuid not null,
      position integer not null check (position > 0),
      time text not null,
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      unique (work_id, id),
      unique (episode_id, position) deferrable initially deferred,
      foreign key (work_id, episode_id) references episodes (work_id, id),
      foreign key (work_id, location_id) references locations (work_id, id)
    )`.execute(db);
  await sql`create index scenes_location on scenes (location_id)`.execute(db);

  // 生成段：一次视频请求覆盖的镜头，都在同一场里。镜头的先后以 shots.position 为准，不另存一份。
  await sql`
    create table segments (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      scene_id uuid not null,
      blocking text not null default '',
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      unique (work_id, scene_id, id),
      foreign key (work_id, scene_id) references scenes (work_id, id)
    )`.execute(db);
  await sql`create index segments_scene on segments (scene_id)`.execute(db);

  await sql`
    create table shots (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null,
      scene_id uuid not null,
      segment_id uuid not null,
      number integer not null check (number > 0),
      position integer not null check (position > 0),
      duration_ms integer not null check (duration_ms > 0),
      size text check (size in
        ('extreme_wide', 'wide', 'medium', 'medium_close', 'close', 'extreme_close')),
      camera_move text check (camera_move in
        ('static', 'push_in', 'pull_out', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right',
         'tilt_up', 'tilt_down', 'truck_left', 'truck_right', 'pedestal_up', 'pedestal_down',
         'tracking', 'arc_left', 'arc_right', 'handheld')),
      action text not null default '',
      camera_position text not null default '',
      lens text not null default '',
      composition text not null default '',
      eyeline text not null default '',
      focus text not null default '',
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      unique (work_id, id),
      unique (work_id, number),
      unique (scene_id, position) deferrable initially deferred,
      foreign key (work_id, scene_id) references scenes (work_id, id),
      foreign key (work_id, scene_id, segment_id) references segments (work_id, scene_id, id)
    )`.execute(db);
  await sql`create index shots_segment on shots (segment_id)`.execute(db);

  // 出场角色和各自的造型。造型必须属于这个角色，由外键保证。
  await sql`alter table looks add unique (work_id, character_id, id)`.execute(db);
  await sql`
    create table shot_cast (
      shot_id uuid not null,
      work_id uuid not null,
      character_id uuid not null,
      look_id uuid not null,
      position integer not null check (position > 0),
      primary key (shot_id, character_id),
      unique (shot_id, position),
      foreign key (work_id, shot_id) references shots (work_id, id) on delete cascade,
      foreign key (work_id, character_id, look_id) references looks (work_id, character_id, id)
    )`.execute(db);
  await sql`create index shot_cast_look on shot_cast (look_id)`.execute(db);

  await sql`
    create table lines (
      id uuid primary key,
      work_id uuid not null,
      shot_id uuid not null,
      character_id uuid not null,
      position integer not null check (position > 0),
      text text not null check (text <> ''),
      tone text not null,
      offscreen boolean not null,
      created_at timestamptz not null default now(),
      unique (work_id, id),
      unique (shot_id, position) deferrable initially deferred,
      foreign key (work_id, shot_id) references shots (work_id, id) on delete cascade,
      foreign key (work_id, character_id) references characters (work_id, id)
    )`.execute(db);
  await sql`create index lines_character on lines (character_id)`.execute(db);
}
