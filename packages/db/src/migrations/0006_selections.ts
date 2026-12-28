import { type Kysely, sql } from 'kysely';

/** 选用，以及“没影响，继续用”的确认。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 每次选用、换掉、取消都加一条，最新的一条就是现在的选用，所以能查到是谁在什么时候选的。
  // 视频按生成段选，配音按台词选。镜头或台词删除时一起删，候选本身是任务，仍然保留。
  await sql`
    create table selections (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      segment_id uuid,
      line_id uuid,
      -- 为空表示取消选用。
      job_id uuid,
      selected_by uuid not null references users (id),
      created_at timestamptz not null default clock_timestamp(),
      check ((segment_id is null) <> (line_id is null)),
      foreign key (work_id, segment_id) references segments (work_id, id) on delete cascade,
      foreign key (work_id, line_id) references lines (work_id, id) on delete cascade,
      foreign key (work_id, job_id) references jobs (work_id, id)
    )`.execute(db);
  await sql`create index selections_segment on selections (segment_id)`.execute(db);
  await sql`create index selections_line on selections (line_id)`.execute(db);

  // 指纹由确认时看到的全部改动算出。之后又有别的改动，指纹对不上，就会再次提示。
  // changes 是这些改动的内容，用来说明确认之后又改了什么。
  await sql`
    create table accepted_changes (
      id uuid primary key default uuidv7(),
      work_id uuid not null,
      job_id uuid not null,
      fingerprint text not null,
      changes jsonb not null,
      accepted_by uuid not null references users (id),
      created_at timestamptz not null default clock_timestamp(),
      constraint accepted_changes_unique unique (job_id, fingerprint),
      foreign key (work_id, job_id) references jobs (work_id, id)
    )`.execute(db);

  for (const table of ['selections', 'accepted_changes']) {
    await sql`
      create trigger refuse_change before update on ${sql.table(table)}
        for each row execute function refuse_change()`.execute(db);
  }
}
