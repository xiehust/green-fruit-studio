import { type Kysely, sql } from 'kysely';

/**
 * 每张表都带 work_id，引用时把它一起放进外键，所以数据库会拒绝引用别的作品的内容。
 * 以后引用角色、造型、地点、定稿或媒体文件的表照着做：foreign key (work_id, xxx_id)。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table characters (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null references works (id),
      name text not null check (name <> ''),
      appearance text not null,
      voice_id text,
      disabled_at timestamptz,
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      constraint characters_name_unique unique (work_id, name),
      unique (work_id, id)
    )`.execute(db);

  await sql`
    create table looks (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null,
      character_id uuid not null,
      name text not null check (name <> ''),
      description text not null,
      disabled_at timestamptz,
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      constraint looks_name_unique unique (character_id, name),
      unique (work_id, id),
      foreign key (work_id, character_id) references characters (work_id, id) on delete cascade
    )`.execute(db);

  await sql`
    create table locations (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null references works (id),
      name text not null check (name <> ''),
      description text not null,
      disabled_at timestamptz,
      version integer not null default 1,
      save_id uuid not null,
      created_at timestamptz not null default now(),
      constraint locations_name_unique unique (work_id, name),
      unique (work_id, id)
    )`.execute(db);

  // 文件在磁盘上的名字就是 id。先写好文件再加记录，所以有记录就一定有文件。
  await sql`
    create table media_files (
      id uuid primary key,
      request_id uuid not null unique,
      work_id uuid not null references works (id),
      content_type text not null
        check (content_type in ('image/png', 'image/jpeg', 'image/webp')),
      byte_size integer not null check (byte_size > 0),
      width integer not null check (width > 0),
      height integer not null check (height > 0),
      created_at timestamptz not null default now(),
      unique (work_id, id)
    )`.execute(db);

  // 造型和地点正在使用的参考图。每行只属于其中一个，用途也要和它相符。
  await sql`
    create table reference_images (
      media_id uuid primary key,
      work_id uuid not null,
      look_id uuid,
      location_id uuid,
      purpose text not null,
      check (
        (look_id is not null and location_id is null and purpose in ('front', 'side', 'face'))
        or (location_id is not null and look_id is null and purpose in ('wide', 'other'))
      ),
      foreign key (work_id, media_id) references media_files (work_id, id),
      foreign key (work_id, look_id) references looks (work_id, id) on delete cascade,
      foreign key (work_id, location_id) references locations (work_id, id) on delete cascade
    )`.execute(db);
  await sql`
    create unique index reference_images_one_per_look_purpose
      on reference_images (look_id, purpose)`.execute(db);
  await sql`
    create unique index reference_images_one_wide_per_location
      on reference_images (location_id) where purpose = 'wide'`.execute(db);
  await sql`create index reference_images_location on reference_images (location_id)`.execute(db);

  // 定稿。外键不带 on delete，所以有定稿的造型和地点删不掉，它们所属的角色也删不掉。
  await sql`
    create table approved_references (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      look_id uuid,
      location_id uuid,
      number integer not null check (number > 0),
      name text not null,
      description text not null,
      character_name text,
      character_appearance text,
      approved_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      check (
        (look_id is not null and location_id is null
          and character_name is not null and character_appearance is not null)
        or (location_id is not null and look_id is null
          and character_name is null and character_appearance is null)
      ),
      unique (look_id, number),
      unique (location_id, number),
      unique (work_id, id),
      foreign key (work_id, look_id) references looks (work_id, id),
      foreign key (work_id, location_id) references locations (work_id, id)
    )`.execute(db);
  await sql`
    create table approved_reference_images (
      approved_id uuid not null,
      media_id uuid not null,
      work_id uuid not null,
      purpose text not null check (purpose in ('front', 'side', 'face', 'wide', 'other')),
      primary key (approved_id, media_id),
      foreign key (work_id, approved_id) references approved_references (work_id, id),
      foreign key (work_id, media_id) references media_files (work_id, id)
    )`.execute(db);
  await sql`
    create index approved_reference_images_media on approved_reference_images (media_id)
  `.execute(db);

  // 定稿写入后不能改、不能删，也不能在确认之后再往里加图片。
  await sql`
    create function refuse_change() returns trigger language plpgsql as $$
    begin
      raise exception '% 的内容不可修改', tg_table_name using errcode = 'restrict_violation';
    end $$`.execute(db);
  await sql`
    create function require_new_approval() returns trigger language plpgsql as $$
    begin
      -- now() 是事务开始的时间，相等说明定稿就是在这次事务里建的。
      if not exists (
        select from approved_references where id = new.approved_id and created_at = now()
      ) then
        raise exception '已有定稿不能再加图片' using errcode = 'restrict_violation';
      end if;
      return new;
    end $$`.execute(db);
  for (const table of ['approved_references', 'approved_reference_images']) {
    await sql`
      create trigger refuse_change before update or delete on ${sql.table(table)}
        for each row execute function refuse_change()`.execute(db);
    await sql`
      create trigger refuse_truncate before truncate on ${sql.table(table)}
        for each statement execute function refuse_change()`.execute(db);
  }
  // 提交时检查图片是否齐全：造型正好是正面、侧面和脸部特写各一张；地点有一张全景，其余只能是
  // 其他角度。推迟到提交时，因为定稿和它的图片是先后写入的。
  await sql`
    create function require_complete_approval() returns trigger language plpgsql as $$
    declare
      purposes text[] := array(
        select purpose from approved_reference_images where approved_id = new.id order by purpose
      );
    begin
      if (case when new.look_id is not null
        then purposes = array['face', 'front', 'side']
        else array_remove(purposes, 'other') = array['wide']
      end) then
        return null;
      end if;
      raise exception '定稿的图片不齐全，或用途不对' using errcode = 'check_violation';
    end $$`.execute(db);
  await sql`
    create constraint trigger require_complete_approval after insert on approved_references
      deferrable initially deferred
      for each row execute function require_complete_approval()`.execute(db);
  await sql`
    create trigger refuse_change before update on media_files
      for each row execute function refuse_change()`.execute(db);
  await sql`
    create trigger require_new_approval before insert on approved_reference_images
      for each row execute function require_new_approval()`.execute(db);
}
