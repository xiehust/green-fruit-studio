import { type Kysely, sql } from 'kysely';

/**
 * 角色的别名。称呼和别名由触发器一起抄进 character_names，用一个唯一约束保证：
 * 同一部作品里，一个人的称呼或别名不会和另一个人的称呼或别名相同，同时保存也一样。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table characters add column aliases text[] not null default '{}'`.execute(db);

  await sql`
    create table character_names (
      work_id uuid not null,
      character_id uuid not null,
      name text not null check (name <> ''),
      constraint character_names_name_unique primary key (work_id, name),
      foreign key (work_id, character_id) references characters (work_id, id) on delete cascade
    )`.execute(db);
  await sql`create index character_names_character on character_names (character_id)`.execute(db);

  // 自己的别名可以和自己的称呼相同，例如把别名改成了称呼，所以先去重。
  await sql`
    create function copy_character_names() returns trigger language plpgsql as $$
    begin
      delete from character_names where character_id = new.id;
      insert into character_names (work_id, character_id, name)
        select distinct new.work_id, new.id, name from unnest(new.name || new.aliases) as name;
      return null;
    end $$`.execute(db);
  await sql`
    create trigger copy_character_names after insert or update of name, aliases on characters
      for each row execute function copy_character_names()`.execute(db);
  await sql`
    insert into character_names (work_id, character_id, name)
      select work_id, id, name from characters`.execute(db);
}
