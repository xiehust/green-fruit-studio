import { type Kysely, sql } from 'kysely';

/**
 * 空景和开场图，见 ADR 0034。都是任务表里的图片：空景记着是哪一场的，开场图记着是哪个镜头的。
 *
 * 镜头另外用一列 opening_shot_id，不写在 shot_id 里：看一个镜头生成到哪一步、花了多少的地方都读 shot_id，那里说的是
 * 配音和视频。
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 场和镜头删掉之后变成空，任务和图都留着，和造型、地点一样。
  await sql`
    alter table jobs
      add column scene_id uuid,
      add column opening_shot_id uuid,
      add foreign key (work_id, scene_id) references scenes (work_id, id)
        on delete set null (scene_id),
      add foreign key (work_id, opening_shot_id) references shots (work_id, id)
        on delete set null (opening_shot_id),
      drop constraint jobs_image_target_check,
      add constraint jobs_image_target_check
        check (image_target in ('sheet', 'wide', 'other', 'plate', 'opening')),
      add constraint jobs_stage_check check (
        (scene_id is null or image_target = 'plate')
        and (opening_shot_id is null or image_target = 'opening')
        and (image_target is null or image_target not in ('plate', 'opening')
          or (look_id is null and location_id is null))
      )`.execute(db);
  await sql`create index jobs_scene on jobs (scene_id) where scene_id is not null`.execute(db);
  await sql`
    create index jobs_opening_shot on jobs (opening_shot_id)
      where opening_shot_id is not null`.execute(db);

  // 选哪一张，只增不改，最后一条算数，和选视频候选一样。空景按场和哪一面记，开场图按镜头记。
  await sql`
    create table picture_choices (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      scene_id uuid,
      side text check (side in ('front', 'back')),
      shot_id uuid,
      -- 为空表示不用了。
      job_id uuid,
      -- 选的时候是什么样，OpeningSnapshot 或者照着的那张图。以后变了哪样，和它比。
      basis jsonb,
      chosen_by uuid not null references users (id),
      created_at timestamptz not null default clock_timestamp(),
      check ((scene_id is null) = (side is null)),
      check ((scene_id is null) <> (shot_id is null)),
      foreign key (work_id, scene_id) references scenes (work_id, id) on delete cascade,
      foreign key (work_id, shot_id) references shots (work_id, id) on delete cascade,
      foreign key (work_id, job_id) references jobs (work_id, id)
    )`.execute(db);
  await sql`
    create index picture_choices_scene on picture_choices (scene_id, side)
      where scene_id is not null`.execute(db);
  await sql`
    create index picture_choices_shot on picture_choices (shot_id)
      where shot_id is not null`.execute(db);
  await sql`create index picture_choices_job on picture_choices (job_id)`.execute(db);
  // 场和镜头删掉时，由删它们的那一条发。
  await sql`
    select watch_changes('picture_choices'::regclass, 'choices', ${`
      select changed.work_id as work, scenes.episode_id as episode from changed
        left join shots on shots.id = changed.shot_id
        join scenes on scenes.id = coalesce(changed.scene_id, shots.scene_id)`})`.execute(db);
  await sql`select guard_work('picture_choices'::regclass)`.execute(db);
  await sql`
    create trigger refuse_change before update on picture_choices
      for each row execute function refuse_change()`.execute(db);
}
