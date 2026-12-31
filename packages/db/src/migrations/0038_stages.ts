import { type Kysely, sql } from 'kysely';

/**
 * 舞台：一场戏的站位，和每个镜头的机位、姿势，见 ADR 0033。
 *
 * 一场最多一行，内容放在一起存：站位全场共用，分开存会一半新一半旧。里面只有摆过的，没有摆过的读的时候由程序先排。
 * save_id 和 scene_id 一样时也算没有摆过：agent 摆的改回去之后就是这样。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table stages (
      scene_id uuid primary key,
      work_id uuid not null,
      content jsonb not null check (
        jsonb_typeof(content -> 'people') = 'array' and jsonb_typeof(content -> 'shots') = 'array'
        and jsonb_typeof(content -> 'note') = 'string'
      ),
      -- 上一次给各段写的开场站位，按段的编号。和现在的一字不差，才是程序写的，才能跟着换。
      blockings jsonb not null default '{}' check (jsonb_typeof(blockings) = 'object'),
      version integer not null check (version > 1),
      save_id uuid not null,
      updated_at timestamptz not null default now(),
      foreign key (work_id, scene_id) references scenes (work_id, id) on delete cascade
    )`.execute(db);
  await sql`create index stages_work on stages (work_id)`.execute(db);
  await sql`
    select watch_changes('stages'::regclass, 'shots',
      'select changed.work_id as work, scenes.episode_id as episode
        from changed join scenes on scenes.id = changed.scene_id')`.execute(db);
  await sql`select guard_work('stages'::regclass)`.execute(db);
}
