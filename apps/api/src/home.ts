import type { Database } from '@green-fruit/db';
import { isWorkerRunning } from '@green-fruit/jobs';
import {
  ACTIVE_STATUSES,
  type ActiveJob,
  ATTENTION_STATUSES,
  type Home,
  type HomeEpisode,
  type HomeTodo,
  type HomeWork,
  type JobKind,
  type LatestEpisode,
  type ShotLink,
  type Spending,
  type SpendingByMode,
  shotsOf,
  type WorkPosition,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { readEpisodeProgressIn } from './progress.ts';
import { readSegments } from './segments.ts';
import { readMadeStages, type SegmentStage } from './stages.ts';
import { readWorkSummary } from './work-summary.ts';

/** 首页各列只列前几件，另外写总数。 */
const TODOS_SHOWN = 6;
const ACTIVE_SHOWN = 5;

/**
 * 首页的全部内容。查询的次数和作品多少无关；镜头做到哪一步，和集的页面用同一套规则算。
 * 要在 readConsistently 里调用，各处的数字才对得上。
 */
export async function readHome(db: Kysely<Database>, monthStart: Date): Promise<Home> {
  const rows = await db
    .selectFrom('works')
    .select(['id', 'name', 'aspect_ratio', 'style_type'])
    .execute();
  const changedAt = await readChangedAt(db);
  const timeOf = (id: string) => changedAt.get(id)?.getTime() ?? 0;
  const works = rows.sort((a, b) => timeOf(b.id) - timeOf(a.id) || (a.id < b.id ? 1 : -1));
  const names = new Map(works.map((work) => [work.id, work.name]));

  const episodes = await readEpisodes(db);
  const shots = await readShots(db);
  const stages = await readStagesOfAll(db);
  const scripts = await readScripts(db);
  const todos = await readTodos(db, { works, episodes, shots, stages, scripts });
  const spending = await readSpendingByWork(db);
  const covers = await readCovers(db);

  const episodesOf = Map.groupBy(episodes, (episode) => episode.work_id);
  const shotsOf = Map.groupBy(shots, (shot) => shot.episode_id);
  const todosOf = Map.groupBy(todos, (todo) => todo.work.id);
  const newest = (list: EpisodeRow[]) =>
    list.reduce<EpisodeRow | undefined>(
      (latest, one) => (latest && latest.changed_at >= one.changed_at ? latest : one),
      undefined,
    );
  const positionOf = (workId: string): WorkPosition => {
    const own = episodesOf.get(workId) ?? [];
    const current = newest(own);
    if (!current) return { kind: 'script', ...stateOfScript(scripts.get(workId)) };
    const inside = shotsOf.get(current.id) ?? [];
    return {
      kind: 'episode',
      episode: toEpisode(current),
      episodes: own.length,
      shots: inside.length,
      selected: inside.filter((shot) => stages.get(shot.segment_id)?.stage === 'selected').length,
    };
  };

  const latest = newest(episodes);
  return {
    works: works.map(
      (work): HomeWork => ({
        id: work.id,
        name: work.name,
        aspectRatio: work.aspect_ratio,
        styleType: work.style_type,
        coverId: covers.get(work.id) ?? null,
        changedAt: new Date(timeOf(work.id)).toISOString(),
        spending: spending.get(work.id) ?? noSpending(),
        todos: todosOf.get(work.id)?.length ?? 0,
        position: positionOf(work.id),
      }),
    ),
    latest: latest ? await readLatest(latest) : null,
    todos: { total: todos.length, items: todos.slice(0, TODOS_SHOWN) },
    active: await readActive(db, names),
    month: await readMonth(db, monthStart),
    workerRunning: await isWorkerRunning(db),
  };

  async function readLatest(row: EpisodeRow): Promise<LatestEpisode | null> {
    const work = works.find(({ id }) => id === row.work_id);
    if (!work) return null;
    return {
      episode: toEpisode(row),
      aspectRatio: work.aspect_ratio,
      styleType: work.style_type,
      coverId: covers.get(work.id) ?? null,
      shots: (shotsOf.get(row.id) ?? []).map((shot) => ({
        ...toLink(shot),
        durationMs: shot.duration_ms,
      })),
      summary: await readWorkSummary(db, work.id),
      progress: await readEpisodeProgressIn(db, row.id),
    };
  }
}

const noSpending = (): SpendingByMode => ({ simulated: noCost(), real: noCost() });
const noCost = (): Spending => ({ reservedCents: 0, settledCents: 0 });

interface EpisodeRow {
  id: string;
  work_id: string;
  title: string;
  order: number;
  changed_at: Date;
}
const toEpisode = ({ id, order, title }: HomeEpisode): HomeEpisode => ({ id, order, title });

interface ShotRow {
  id: string;
  number: number;
  segment_id: string;
  episode_id: string;
  duration_ms: number;
}
const toLink = ({ id, number }: ShotRow): ShotLink => ({ id, number });

/**
 * 作品里任何内容最近一次改动的时间。生成任务只看提交的时间：后台做完了，不算主人改过。
 */
async function readChangedAt(db: Kysely<Database>): Promise<Map<string, Date>> {
  const { rows } = await sql<{ work_id: string; at: Date }>`
    select work_id, max(at) as at from (
      select id as work_id, updated_at as at from works
      union all select work_id, max(updated_at) from characters group by work_id
      union all select work_id, max(updated_at) from looks group by work_id
      union all select work_id, max(updated_at) from locations group by work_id
      union all select work_id, max(created_at) from approved_references group by work_id
      union all select work_id, max(updated_at) from episodes group by work_id
      union all select work_id, max(updated_at) from scenes group by work_id
      union all select work_id, max(updated_at) from segments group by work_id
      union all select work_id, max(updated_at) from shots group by work_id
      union all select work_id, max(created_at) from selections group by work_id
      union all select work_id, max(created_at) from jobs group by work_id
      union all select work_id, max(created_at) from scripts group by work_id
      union all select work_id, max(created_at) from breakdown_versions group by work_id
    ) as changes group by work_id`.execute(db);
  return new Map(rows.map((row) => [row.work_id, row.at]));
}

/** 全部的集，以及各自最近一次改动的时间：改集、场、镜头和站位，提交生成，选用，都算。 */
async function readEpisodes(db: Kysely<Database>): Promise<EpisodeRow[]> {
  const { rows } = await sql<EpisodeRow>`
    with inside as (
      select scenes.episode_id, shots.id as shot_id, shots.segment_id,
        greatest(shots.updated_at, segments.updated_at) as at
      from shots
      join scenes on scenes.id = shots.scene_id
      join segments on segments.id = shots.segment_id
    ), changes as (
      select id as episode_id, updated_at as at from episodes
      union all select episode_id, updated_at from scenes
      union all select episode_id, at from inside
      union all
        select inside.episode_id, jobs.created_at from jobs join inside on inside.shot_id = jobs.shot_id
      union all
        select inside.episode_id, selections.created_at from selections
        join inside on inside.segment_id = selections.segment_id
    )
    select episodes.id, episodes.work_id, episodes.title,
      row_number() over (partition by episodes.work_id order by episodes.position)::int as "order",
      latest.at as changed_at
    from episodes
    join (select episode_id, max(at) as at from changes group by episode_id) as latest
      on latest.episode_id = episodes.id
    order by episodes.work_id, episodes.position`.execute(db);
  return rows;
}

/** 全部镜头，按集里的先后。 */
const readShots = (db: Kysely<Database>): Promise<ShotRow[]> =>
  db
    .selectFrom('shots')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .select(['shots.id', 'shots.number', 'shots.segment_id', 'shots.duration_ms'])
    .select('scenes.episode_id')
    .orderBy('scenes.episode_id')
    .orderBy('scenes.position')
    .orderBy('shots.position')
    .execute();

/** 有候选的各段做到了哪一步。还没有候选的，首页用不到差在哪里，所以不算。 */
async function readStagesOfAll(db: Kysely<Database>): Promise<Map<string, SegmentStage>> {
  const rows = await db
    .selectFrom('jobs')
    .select('segment_id')
    .distinct()
    .where('kind', '=', 'video')
    .where('status', '=', 'succeeded')
    .where('segment_id', 'is not', null)
    .execute();
  const contents = await readSegments(
    db,
    rows.flatMap((row) => row.segment_id ?? []),
  );
  return readMadeStages(db, contents);
}

async function readSpendingByWork(db: Kysely<Database>): Promise<Map<string, SpendingByMode>> {
  const rows = await db
    .selectFrom('jobs')
    .select([
      'work_id',
      'simulated',
      'cost_state',
      sql<number>`sum(cost_cents)::float8`.as('cents'),
    ])
    .groupBy(['work_id', 'simulated', 'cost_state'])
    .execute();
  const result = new Map<string, SpendingByMode>();
  for (const { work_id, simulated, cost_state, cents } of rows) {
    const total = result.get(work_id) ?? noSpending();
    result.set(work_id, total);
    addCost(simulated ? total.simulated : total.real, cost_state, cents);
  }
  return result;
}

function addCost(spending: Spending, state: string, cents: number) {
  if (state === 'reserved') spending.reservedCents += cents;
  if (state === 'settled') spending.settledCents += cents;
}

async function readMonth(db: Kysely<Database>, monthStart: Date): Promise<Home['month']> {
  const rows = await db
    .selectFrom('jobs')
    .select(['kind', 'simulated', 'cost_state', sql<number>`sum(cost_cents)::float8`.as('cents')])
    .where('created_at', '>=', monthStart)
    .groupBy(['kind', 'simulated', 'cost_state'])
    .execute();
  const byKind = (): Record<JobKind, Spending> => ({
    video: noCost(),
    speech: noCost(),
    breakdown: noCost(),
  });
  const month = { simulated: byKind(), real: byKind() };
  for (const { kind, simulated, cost_state, cents } of rows) {
    addCost((simulated ? month.simulated : month.real)[kind], cost_state, cents);
  }
  return month;
}

/** 每部作品最近定稿的地点全景。 */
async function readCovers(db: Kysely<Database>): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom('approved_reference_images as image')
    .innerJoin('approved_references as approved', 'approved.id', 'image.approved_id')
    .distinctOn('approved.work_id')
    .select(['approved.work_id', 'image.media_id'])
    .where('image.purpose', '=', 'wide')
    .orderBy('approved.work_id')
    .orderBy('approved.created_at', 'desc')
    .execute();
  return new Map(rows.map((row) => [row.work_id, row.media_id]));
}

async function readActive(
  db: Kysely<Database>,
  names: ReadonlyMap<string, string>,
): Promise<Home['active']> {
  const rows = await selectJobs(db)
    .select(['created_at', 'received_chars', 'script_episode_id'])
    .where('status', 'in', [...ACTIVE_STATUSES])
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return {
    total: rows.length,
    items: rows.slice(0, ACTIVE_SHOWN).map(
      (row): ActiveJob => ({
        ...toJob(row),
        work: { id: row.work_id, name: names.get(row.work_id) ?? '' },
        createdAt: row.created_at.toISOString(),
        receivedChars: row.received_chars,
        scriptEpisodeId: row.script_episode_id,
      }),
    ),
  };
}

const selectJobs = (db: Kysely<Database>) =>
  db
    .selectFrom('jobs')
    .select(['id', 'work_id', 'kind', 'status', 'shot_id', 'shot_number', 'simulated'])
    // 配音是台词原文，拆剧本是集名，视频没有。
    .select(sql<string>`coalesce(input->>'text', input->>'title', '')`.as('text'));

const toJob = (row: Awaited<ReturnType<ReturnType<typeof selectJobs>['execute']>>[number]) => ({
  id: row.id,
  kind: row.kind,
  status: row.status,
  shotId: row.shot_id,
  shotNumber: row.shot_number,
  simulated: row.simulated,
  text: row.text,
});

// ---- 剧本 ----

interface ScriptEpisodeState {
  episode: HomeEpisode;
  /** 最近一次拆分任务。 */
  job: { status: string; problem: string } | null;
  /** 最近一份还没有确认的拆分稿。已经确认过一份之后，不再催。 */
  draft: { scenes: number; shots: number } | null;
  isConfirmed: boolean;
}

/** 每部作品最近导入的那份剧本，一集一项，按先后。更早导入的不管，因为不能删除，会一直催。 */
async function readScripts(db: Kysely<Database>): Promise<Map<string, ScriptEpisodeState[]>> {
  const episodes = await db
    .with('latest', (qb) =>
      qb
        .selectFrom('scripts')
        .distinctOn('work_id')
        .select(['id', 'work_id'])
        .orderBy('work_id')
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc'),
    )
    .selectFrom('script_episodes as episode')
    .innerJoin('latest', 'latest.id', 'episode.script_id')
    .select(['episode.id', 'episode.work_id', 'episode.title', 'episode.position as order'])
    .orderBy('episode.position')
    .execute();
  if (episodes.length === 0) return new Map();
  const ids = episodes.map((episode) => episode.id);
  const jobs = await db
    .selectFrom('jobs')
    .distinctOn('script_episode_id')
    .select(['script_episode_id', 'status', 'problem'])
    .where('script_episode_id', '=', anyOf(ids))
    .orderBy('script_episode_id')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const drafts = await db
    .selectFrom('breakdowns')
    .select(['id', 'script_episode_id', 'version', 'confirmed_at'])
    .where('script_episode_id', '=', anyOf(ids))
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const draftsOf = Map.groupBy(drafts, (draft) => draft.script_episode_id);
  const waiting = [...draftsOf.values()].flatMap((own) =>
    own[0] && own.every((draft) => draft.confirmed_at === null) ? own[0] : [],
  );
  const contents = await db
    .selectFrom('breakdown_versions as version')
    .innerJoin('breakdowns as draft', (join) =>
      join
        .onRef('draft.id', '=', 'version.breakdown_id')
        .onRef('draft.version', '=', 'version.version'),
    )
    .select(['draft.script_episode_id', 'version.content'])
    .where('draft.id', '=', anyOf(waiting.map((draft) => draft.id)))
    .execute();
  const states = episodes.map((row) => {
    const content = contents.find((one) => one.script_episode_id === row.id)?.content;
    return {
      workId: row.work_id,
      episode: toEpisode(row),
      job: jobs.find((job) => job.script_episode_id === row.id) ?? null,
      draft: content ? { scenes: content.scenes.length, shots: shotsOf(content).length } : null,
      isConfirmed: (draftsOf.get(row.id) ?? []).some((draft) => draft.confirmed_at !== null),
    };
  });
  return Map.groupBy(states, (state) => state.workId);
}

const isRunning = ({ job }: ScriptEpisodeState) =>
  job?.status === 'queued' || job?.status === 'submitting';
/** 最近一次没有拆成，手上也没有能用的拆分稿。 */
const isFailed = (state: ScriptEpisodeState) =>
  state.job?.status === 'failed' && !state.draft && !state.isConfirmed;

function stateOfScript(
  episodes: ScriptEpisodeState[] = [],
): Omit<Extract<WorkPosition, { kind: 'script' }>, 'kind'> {
  const draft = episodes.find((one) => one.draft);
  const failed = episodes.find(isFailed);
  const running = episodes.find(isRunning);
  const at = (state: 'draft' | 'failed' | 'running' | 'imported', one: ScriptEpisodeState) => ({
    state,
    scriptEpisodeId: one.episode.id,
  });
  if (draft) return at('draft', draft);
  if (failed) return at('failed', failed);
  if (running) return at('running', running);
  return episodes[0] ? at('imported', episodes[0]) : { state: 'none', scriptEpisodeId: null };
}

// ---- 等人处理的事 ----

/**
 * 跨作品汇总，要紧的在前：和钱有关的，拆分稿，待选用，可能过期，挡住生成的未定稿。
 * 同一类里最近改过的作品在前。同一集里待选用的镜头合成一件，不然一集就能占满整列。
 */
async function readTodos(
  db: Kysely<Database>,
  {
    works,
    episodes,
    shots,
    stages,
    scripts,
  }: {
    works: { id: string; name: string }[];
    episodes: EpisodeRow[];
    shots: ShotRow[];
    stages: ReadonlyMap<string, SegmentStage>;
    scripts: ReadonlyMap<string, ScriptEpisodeState[]>;
  },
): Promise<HomeTodo[]> {
  const jobs = await selectJobs(db)
    .select('cost_cents')
    .where('status', 'in', [...ATTENTION_STATUSES])
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const unapproved = await readUnapproved(db);
  const jobsOf = Map.groupBy(jobs, (job) => job.work_id);
  const episodesOf = Map.groupBy(episodes, (episode) => episode.work_id);
  const shotsOf = Map.groupBy(shots, (shot) => shot.episode_id);

  const groups = works.map(({ id, name }) => {
    const work = { id, name };
    const attention = jobsOf.get(id) ?? [];
    const own = scripts.get(id) ?? [];
    const waiting = (kind: 'to_select' | 'expired') =>
      (episodesOf.get(id) ?? []).flatMap((episode): HomeTodo[] => {
        const inside = (shotsOf.get(episode.id) ?? []).flatMap((shot) => {
          const found = stages.get(shot.segment_id);
          return found?.stage === kind ? [{ shot, found }] : [];
        });
        if (inside.length === 0) return [];
        return [
          {
            work,
            kind,
            episode: toEpisode(episode),
            shots: inside.map(({ shot, found }) => ({
              ...toLink(shot),
              candidates: found.candidates,
            })),
            reasons: [...new Set(inside.flatMap(({ found }) => found.reasons))],
          },
        ];
      });
    const toJobTodo = (job: (typeof jobs)[number]): HomeTodo => ({
      work,
      kind: 'job',
      job: toJob(job),
      cents: job.cost_cents,
    });
    const blocking = unapproved.get(id);
    return [
      attention.filter((job) => job.status === 'unknown').map(toJobTodo),
      attention.filter((job) => job.status !== 'unknown').map(toJobTodo),
      own.filter(isFailed).map(
        ({ episode, job }): HomeTodo => ({
          work,
          kind: 'breakdown_failed',
          scriptEpisode: episode,
          problem: job?.problem ?? '',
        }),
      ),
      own.flatMap(({ episode, draft }): HomeTodo[] =>
        draft ? [{ work, kind: 'breakdown', scriptEpisode: episode, ...draft }] : [],
      ),
      waiting('to_select'),
      waiting('expired'),
      blocking ? [{ work, kind: 'unapproved', ...blocking } satisfies HomeTodo] : [],
    ];
  });
  // 先按哪一类，再按作品。
  const kinds = Math.max(0, ...groups.map((group) => group.length));
  return Array.from({ length: kinds }, (_, kind) =>
    groups.flatMap((group) => group[kind] ?? []),
  ).flat();
}

type Blocking = Pick<Extract<HomeTodo, { kind: 'unapproved' }>, 'references' | 'shots'>;

/** 镜头用到了、还一版定稿都没有的造型和地点，以及一共挡住几个镜头。 */
async function readUnapproved(db: Kysely<Database>): Promise<Map<string, Blocking>> {
  const { rows } = await sql<{
    work_id: string;
    shot_id: string;
    kind: 'look' | 'location';
    id: string;
    name: string;
  }>`
    select shot.work_id, shot.shot_id, 'look' as kind, looks.id,
      characters.name || '·' || looks.name as name
    from shot_cast as shot
    join looks on looks.id = shot.look_id
    join characters on characters.id = looks.character_id
    where not exists (select from approved_references where look_id = looks.id)
    union all
    select shots.work_id, shots.id, 'location', locations.id, locations.name
    from shots
    join scenes on scenes.id = shots.scene_id
    join locations on locations.id = scenes.location_id
    where not exists (select from approved_references where location_id = locations.id)
    order by kind, id`.execute(db);
  return new Map(
    [...Map.groupBy(rows, (row) => row.work_id)].map(([workId, own]) => [
      workId,
      {
        references: [
          ...new Map(own.map(({ kind, id, name }) => [id, { kind, id, name }])).values(),
        ],
        shots: new Set(own.map((row) => row.shot_id)).size,
      },
    ]),
  );
}
