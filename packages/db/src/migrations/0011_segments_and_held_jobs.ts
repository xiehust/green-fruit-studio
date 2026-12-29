import { type Kysely, sql } from 'kysely';

/** 几个镜头合成一段和拆开，以及余额不足时停下来的任务。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 合成一段或者拆开之后，原来的生成段不删，写明它拍的是哪几个镜头。候选、选用和选的视频模型都挂在段上，
  // 所以都还在；拆回去时接着用它，不用重做。
  //
  // 为空表示正在用。不为空时没有镜头属于它，里面是它原来的镜头，按先后；镜头可能后来删了，所以不是外键。
  await sql`
    alter table segments add column retired_shots uuid[]
      check (retired_shots is null or cardinality(retired_shots) > 0)`.execute(db);
  await sql`
    create index segments_retired on segments (scene_id) where retired_shots is not null
  `.execute(db);
  // 合成一段时，各段选的模型不同，由程序定一个。拆开时，程序定的不算，各自恢复原来选的；之后人又选过的才算。
  await sql`
    alter table segments add column model_from_merge boolean not null default false`.execute(db);

  await sql`
    alter table jobs
      -- 因为要人先处理（余额不足）停下来的时间。交上去，或者人确认过，就清空。
      add column paused_at timestamptz,
      -- 停下之后又变了什么、所以不能自动交，要人确认。为空表示不用。
      add column confirm_reasons text[]
        check (confirm_reasons is null or
          (status = 'queued' and paused_at is not null and cardinality(confirm_reasons) > 0)),
      -- 人确认时现在的内容是什么样，用 contentKey 算。之后没有再变，就不再问。
      add column confirmed_key text`.execute(db);
}
