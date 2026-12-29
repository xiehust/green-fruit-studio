import { type Kysely, sql } from 'kysely';

/** 换剧本：一集现在用的是哪份剧本，每次换了什么，以及只拆几段的结果。 */
export async function up(db: Kysely<unknown>): Promise<void> {
  // 没有导入剧本、自己建的集为空。
  await sql`alter table episodes add column script_episode_id uuid`.execute(db);
  // 只是补上以前没有记的，不算主人改过这一集，否则首页会以为刚刚在做它。
  await sql`alter table episodes disable trigger set_updated_at`.execute(db);
  await sql`
    update episodes set script_episode_id = breakdowns.script_episode_id
    from breakdowns where breakdowns.episode_id = episodes.id`.execute(db);
  await sql`alter table episodes enable trigger set_updated_at`.execute(db);
  await sql`
    alter table episodes add foreign key (work_id, script_episode_id)
      references script_episodes (work_id, id)`.execute(db);
  await sql`create index episodes_script_episode on episodes (script_episode_id)`.execute(db);

  await sql`
    alter table shot_sources
      -- 换剧本时新加的镜头，不是从整集的拆分稿来的。
      alter column breakdown_id drop not null,
      add column action text,
      add column former jsonb not null default '[]' check (jsonb_typeof(former) = 'array')
  `.execute(db);
  await addActions(db);

  // 整段挪到另一场时，段和里面的镜头要一起换场，所以这个检查可以推迟到都改好之后。
  await sql`
    alter table shots alter constraint shots_work_id_scene_id_segment_id_fkey
      deferrable initially immediate`.execute(db);

  await sql`
    create table rescripts (
      id uuid primary key default uuidv7(),
      request_id uuid not null unique,
      work_id uuid not null,
      episode_id uuid not null,
      from_script_episode_id uuid not null,
      to_script_episode_id uuid not null,
      summary jsonb not null,
      omitted text[] not null,
      before jsonb not null,
      after_hash text not null,
      created_by uuid not null references users (id),
      created_at timestamptz not null default now(),
      undone_by uuid references users (id),
      undone_at timestamptz,
      check ((undone_by is null) = (undone_at is null)),
      -- 这一集删除后，也不用再撤销。
      foreign key (work_id, episode_id) references episodes (work_id, id) on delete cascade,
      foreign key (work_id, from_script_episode_id) references script_episodes (work_id, id),
      foreign key (work_id, to_script_episode_id) references script_episodes (work_id, id)
    )`.execute(db);
  await sql`create index rescripts_episode on rescripts (episode_id)`.execute(db);
  await sql`
    create trigger refuse_change before update of
      id, request_id, work_id, episode_id, from_script_episode_id, to_script_episode_id, summary,
      omitted, before, created_by, created_at
      on rescripts for each row execute function refuse_change()`.execute(db);

  await sql`
    create table partial_breakdowns (
      job_id uuid primary key,
      work_id uuid not null,
      script_episode_id uuid not null,
      paragraphs integer[] not null check (cardinality(paragraphs) > 0),
      content jsonb not null,
      problems jsonb not null,
      created_at timestamptz not null default now(),
      foreign key (work_id, job_id) references jobs (work_id, id),
      foreign key (work_id, script_episode_id) references script_episodes (work_id, id)
    )`.execute(db);
  await sql`
    create index partial_breakdowns_script_episode on partial_breakdowns (script_episode_id)
  `.execute(db);
  await sql`
    create trigger refuse_change before update or delete on partial_breakdowns
      for each row execute function refuse_change()`.execute(db);
}

interface OldShot {
  shot_id: string;
  number: number;
  breakdown_id: string;
  paragraphs: number[];
  lines: number;
}
interface OldDraft {
  id: string;
  shots: { action: string; paragraphs: number[]; lines: unknown[]; isRewritten?: boolean }[];
}

/**
 * 补上以前确认的镜头从剧本来的动作。确认时镜头的编号是连着分配的，所以只要找到第一个的编号，就知道
 * 每个镜头是拆分稿里的哪一个。对不上的留空，以后当作主人改写过，不会替他改。
 */
async function addActions(db: Kysely<unknown>) {
  const { rows: shots } = await sql<OldShot>`
    select shot_id, number, breakdown_id, paragraphs, jsonb_array_length(lines) as lines
    from shot_sources join shots on shots.id = shot_sources.shot_id`.execute(db);
  if (shots.length === 0) return;
  const { rows: drafts } = await sql<OldDraft>`
    select breakdowns.id,
      jsonb_path_query_array(version.content, '$.scenes[*].shots[*]') as shots
    from breakdowns join breakdown_versions as version
      on version.breakdown_id = breakdowns.id and version.version = breakdowns.version
    where breakdowns.confirmed_at is not null`.execute(db);
  const actions = drafts.flatMap((draft) =>
    actionsOf(
      draft,
      shots.filter((shot) => shot.breakdown_id === draft.id),
    ),
  );
  if (actions.length === 0) return;
  await sql`alter table shot_sources disable trigger refuse_change`.execute(db);
  await sql`
    update shot_sources set action = found.action
    from jsonb_to_recordset(${JSON.stringify(actions)}::jsonb) as found (shot_id uuid, action text)
    where found.shot_id = shot_sources.shot_id`.execute(db);
  await sql`alter table shot_sources enable trigger refuse_change`.execute(db);
}

function actionsOf(draft: OldDraft, shots: readonly OldShot[]) {
  if (shots.length === 0) return [];
  const highest = Math.max(...shots.map((shot) => shot.number));
  const starts = Array.from({ length: draft.shots.length }, (_, index) => highest - index).filter(
    (first) =>
      shots.every((shot) => {
        const found = draft.shots[shot.number - first];
        return (
          found?.paragraphs.join() === shot.paragraphs.join() && found.lines.length === shot.lines
        );
      }),
  );
  const [first, ...others] = starts;
  if (first === undefined || others.length > 0) return [];
  return shots.flatMap((shot) => {
    const found = draft.shots[shot.number - first];
    return found && !found.isRewritten ? [{ shot_id: shot.shot_id, action: found.action }] : [];
  });
}
