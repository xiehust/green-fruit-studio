import type { Database } from '@green-fruit/db';
import {
  isBusy,
  isFreeJob,
  isPartialSplit,
  isWorkerRunning,
  referenceOf,
  stallOf,
} from '@green-fruit/jobs';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  ACTIVE_STATUSES,
  type ActiveJob,
  ATTENTION_STATUSES,
  ATTENTIONS,
  type Attention,
  agentName,
  CONFIRM_REASON_LABELS,
  CONFIRM_REASONS,
  type Dismissal,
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
import { describeWhat, isFreeApproval } from './agent/approval-items.ts';
import { anyOf } from './any-of.ts';
import { attentionOf } from './attention.ts';
import { readMissingVoices } from './character-voices.ts';
import { type Failure, listFailures, stillFails } from './failures.ts';
import { readEpisodeProgressIn } from './progress.ts';
import { readSegments } from './segments.ts';
import { readMadeStages, type SegmentStage } from './stages.ts';
import { readWorkSummary } from './work-summary.ts';

/** 首页各列只列前几件，另外写总数。 */
const TODOS_SHOWN = 6;
const ACTIVE_SHOWN = 5;

/**
 * 首页的全部内容，归档的都不算。查询的次数和作品多少无关；镜头做到哪一步，和集的页面用同一套规则算。
 * 要在 readConsistently 里调用，各处的数字才对得上。
 */
export async function readHome(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  monthStart: Date,
  /** 给 agent 看的不算开场图，见 readMissingVoices。 */
  options: { withoutOpenings?: boolean } = {},
): Promise<Home> {
  const rows = await db
    .selectFrom('works')
    .select(['id', 'name', 'work_kind', 'aspect_ratio', 'style_type'])
    .where('archived_at', 'is', null)
    .execute();
  const changedAt = await readChangedAt(db);
  const timeOf = (id: string) => changedAt.get(id)?.getTime() ?? 0;
  const works = rows.sort((a, b) => timeOf(b.id) - timeOf(a.id) || (a.id < b.id ? 1 : -1));
  const names = new Map(works.map((work) => [work.id, work.name]));

  const episodes = await readEpisodes(db);
  const shots = await readShots(db);
  const { stages, failures } = await readStagesOfAll(db);
  const scripts = await readScripts(db);
  const unfinished = await readUnfinished(db);
  const todos = await readTodos(db, {
    options,
    works,
    episodes,
    shots,
    stages,
    failures,
    scripts,
    unfinished,
  });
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
        kind: work.work_kind,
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
    active: toActive(unfinished, names),
    month: await readMonth(db, monthStart),
    workerRunning: await isWorkerRunning(db),
    archived: await countArchived(db),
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
      summary: await readWorkSummary(db, work.id, options),
      progress: await readEpisodeProgressIn(db, runtime, row.id, undefined, options),
    };
  }
}

async function countArchived(db: Kysely<Database>): Promise<number> {
  const { count } = await db
    .selectFrom('works')
    .select(sql<number>`count(*)::int`.as('count'))
    .where('archived_at', 'is not', null)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
  return count;
}

export const noSpending = (): SpendingByMode => ({ simulated: noCost(), real: noCost() });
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
      union all
        select work_id, max(placed_at) from reference_images group by work_id
      union all select work_id, max(created_at) from approved_references group by work_id
      union all select work_id, max(created_at) from withdrawn_approvals group by work_id
      union all select work_id, max(updated_at) from episodes group by work_id
      union all select work_id, max(updated_at) from scenes group by work_id
      union all select work_id, max(updated_at) from segments group by work_id
      union all select work_id, max(updated_at) from shots group by work_id
      union all select work_id, max(created_at) from selections group by work_id
      union all select work_id, max(created_at) from accepted_changes group by work_id
      union all select work_id, max(created_at) from jobs group by work_id
      union all select work_id, max(created_at) from scripts group by work_id
      union all select work_id, max(created_at) from breakdown_versions group by work_id
      union all select work_id, max(updated_at) from final_cuts group by work_id
      union all select work_id, max(created_at) from musics group by work_id
      union all select work_id, max(updated_at) from song_cuts group by work_id
      union all select work_id, max(updated_at) from previzes group by work_id
      union all select work_id, max(updated_at) from stages group by work_id
      union all select work_id, max(created_at) from picture_choices group by work_id
    ) as changes group by work_id`.execute(db);
  return new Map(rows.map((row) => [row.work_id, row.at]));
}

/** 全部的集，以及各自最近一次改动的时间：改集、场、镜头和站位，提交生成，选用，确认没影响，都算。 */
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
      union all select episode_id, updated_at from final_cuts
      union all select episode_id, updated_at from song_cuts
      union all
        select scenes.episode_id, stages.updated_at from stages
        join scenes on scenes.id = stages.scene_id
      union all
        select scenes.episode_id, picture.created_at from (
          select scene_id, opening_shot_id as shot_id, created_at from jobs
            where scene_id is not null or opening_shot_id is not null
          union all select scene_id, shot_id, created_at from picture_choices
        ) as picture
        left join shots on shots.id = picture.shot_id
        join scenes on scenes.id = coalesce(picture.scene_id, shots.scene_id)
      union all
        select inside.episode_id, previzes.updated_at from previzes
        join inside on inside.segment_id = previzes.segment_id
      union all
        select inside.episode_id, jobs.created_at from jobs join inside on inside.shot_id = jobs.shot_id
      union all
        select inside.episode_id, selections.created_at from selections
        join inside on inside.segment_id = selections.segment_id
      union all
        select inside.episode_id, selections.created_at from selections
        join lines on lines.id = selections.line_id join inside on inside.shot_id = lines.shot_id
      union all
        select inside.episode_id, accepted.created_at from accepted_changes as accepted
        join jobs on jobs.id = accepted.job_id join inside on inside.shot_id = jobs.shot_id
    )
    select episodes.id, episodes.work_id, episodes.title,
      row_number() over (partition by episodes.work_id order by episodes.position)::int as "order",
      latest.at as changed_at
    from episodes
    join works on works.id = episodes.work_id and works.archived_at is null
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
    .innerJoin('works', 'works.id', 'shots.work_id')
    .select(['shots.id', 'shots.number', 'shots.segment_id', 'shots.duration_ms'])
    .select('scenes.episode_id')
    .where('works.archived_at', 'is', null)
    .orderBy('scenes.episode_id')
    .orderBy('scenes.position')
    .orderBy('shots.position')
    .execute();

/**
 * 有候选的各段做到了哪一步，以及没有生成成功的。还没有候选的，首页用不到差在哪里，所以不算。
 */
async function readStagesOfAll(
  db: Kysely<Database>,
): Promise<{ stages: Map<string, SegmentStage>; failures: Failure[] }> {
  const listed = await listFailures(db);
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('works', 'works.id', 'jobs.work_id')
    .select('segment_id')
    .distinct()
    .where('works.archived_at', 'is', null)
    .where('kind', '=', 'video')
    .where('status', '=', 'succeeded')
    .where('segment_id', 'is not', null)
    .execute();
  const contents = await readSegments(db, [
    ...new Set([
      ...rows.flatMap((row) => row.segment_id ?? []),
      ...listed.flatMap((failure) => (failure.kind === 'video' ? failure.segmentId : [])),
    ]),
  ]);
  return {
    stages: await readMadeStages(db, contents),
    failures: listed.filter((failure) => stillFails(failure, contents)),
  };
}

/** 每一笔花费，包括已经删掉的作品的。 */
const costs = (db: Kysely<Database>) =>
  db
    .selectFrom('jobs')
    .select(['work_id', 'kind', 'simulated', 'cost_state', 'cost_cents', 'created_at'])
    .unionAll(
      db
        .selectFrom('deleted_costs')
        .select(['work_id', 'kind', 'simulated', sql<'settled'>`'settled'`.as('cost_state')])
        .select(['cents as cost_cents', 'created_at']),
    )
    .as('cost');

export async function readSpendingByWork(
  db: Kysely<Database>,
): Promise<Map<string, SpendingByMode>> {
  const rows = await db
    .selectFrom(costs(db))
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
    .selectFrom(costs(db))
    .select(['kind', 'simulated', 'cost_state', sql<number>`sum(cost_cents)::float8`.as('cents')])
    .where('created_at', '>=', monthStart)
    .groupBy(['kind', 'simulated', 'cost_state'])
    .execute();
  const byKind = (): Record<JobKind, Spending> => ({
    video: noCost(),
    speech: noCost(),
    image: noCost(),
    breakdown: noCost(),
    image_prompt: noCost(),
    voice_sample: noCost(),
    sound: noCost(),
    song: noCost(),
    score: noCost(),
    song_parts: noCost(),
  });
  // 只记用量的，花费写的是 0，要另外说明，不然看起来像免费。
  const { unpriced } = await db
    .selectFrom('jobs')
    .select(sql<number>`count(*)::int`.as('unpriced'))
    .where('kind', '=', 'breakdown')
    .where('simulated', '=', false)
    .where('cost_state', '=', 'settled')
    .where('created_at', '>=', monthStart)
    .where(sql`input->>'price'`, 'is', null)
    .executeTakeFirstOrThrow();
  const deleted = await db
    .selectFrom('deleted_costs')
    .select(sql<number>`count(*)::int`.as('unpriced'))
    .where('unpriced', '=', true)
    .where('created_at', '>=', monthStart)
    .executeTakeFirstOrThrow();
  const month = { simulated: byKind(), real: byKind(), unpriced: unpriced + deleted.unpriced };
  for (const { kind, simulated, cost_state, cents } of rows) {
    addCost((simulated ? month.simulated : month.real)[kind], cost_state, cents);
  }
  return month;
}

/** 每部作品最近定稿的地点全景。 */
export async function readCovers(db: Kysely<Database>): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom('approved_reference_images as image')
    .innerJoin('standing_approvals as approved', 'approved.id', 'image.approved_id')
    .distinctOn('approved.work_id')
    .select(['approved.work_id', 'image.media_id'])
    .where('image.purpose', '=', 'wide')
    .orderBy('approved.work_id')
    .orderBy('approved.created_at', 'desc')
    .execute();
  return new Map(rows.map((row) => [row.work_id, row.media_id]));
}

/** 还没有结束的任务，新的在前。why 不为 null 的停下来等人，其余的在后台进行。 */
async function readUnfinished(db: Kysely<Database>) {
  const rows = await selectJobs(db)
    .select(['created_at', 'received_chars', 'script_episode_id', 'cost_cents', 'problem'])
    .select(['attempts', 'overdue_at', 'provider_status', 'video_mode', 'expires_at'])
    .select('stall')
    .select('confirm_reasons')
    .where('status', 'in', [...ACTIVE_STATUSES, ...ATTENTION_STATUSES])
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('works')
            .select('works.id')
            .whereRef('works.id', '=', 'jobs.work_id')
            .where('works.archived_at', 'is not', null),
        ),
      ),
    )
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return rows.map((row) => ({ ...row, why: attentionOf(row) }));
}
type UnfinishedJob = Awaited<ReturnType<typeof readUnfinished>>[number];

function toActive(
  unfinished: readonly UnfinishedJob[],
  names: ReadonlyMap<string, string>,
): Home['active'] {
  const rows = unfinished.filter((row) => row.why === null);
  // 批量可能要等几天；暂停的和查不到的，后台还在查，处理好之后也会变。这些不用一直盯着。
  const isSlow = (row: UnfinishedJob) => row.status === 'submitted' && row.video_mode === 'batch';
  const isWaiting = unfinished.some((row) => ACTIVE_STATUSES.includes(row.status));
  return {
    total: rows.length,
    changes: rows.some((row) => !isSlow(row)) ? 'soon' : isWaiting ? 'later' : 'never',
    items: rows.slice(0, ACTIVE_SHOWN).map(
      (row): ActiveJob => ({
        ...toJob(row),
        work: { id: row.work_id, name: names.get(row.work_id) ?? '' },
        createdAt: row.created_at.toISOString(),
        receivedChars: row.received_chars,
        scriptEpisodeId: row.script_episode_id,
        mode: row.video_mode,
        stall: stallOf(row),
        expiresAt: row.expires_at?.toISOString() ?? null,
        providerStatus: row.provider_status,
        problem: row.problem,
      }),
    ),
  };
}

/** 几个任务要确认的原因合在一起。 */
function describeConfirm(jobs: readonly Pick<UnfinishedJob, 'confirm_reasons'>[]): string {
  const found = CONFIRM_REASONS.filter((reason) =>
    jobs.some((job) => job.confirm_reasons?.includes(reason)),
  );
  return `余额不足停下之后，${found.map((reason) => CONFIRM_REASON_LABELS[reason]).join('，')}`;
}

const selectJobs = (db: Kysely<Database>) =>
  db
    .selectFrom('jobs')
    .select(['id', 'work_id', 'kind', 'status', 'shot_id', 'shot_number', 'model', 'simulated'])
    .select(['look_id', 'location_id', 'busy_refusals'])
    // 配音是台词原文，拆剧本是集名，图片是画的是什么，环境声是哪个地点，视频没有。
    .select(sql<string>`coalesce(input->>'text', input->>'title', '')`.as('text'));

const toJob = (row: UnfinishedJob) => ({
  id: row.id,
  kind: row.kind,
  status: row.status,
  shotId: row.shot_id,
  shotNumber: row.shot_number,
  simulated: row.simulated,
  free: isFreeJob(row),
  text: row.text,
  reference: referenceOf(row),
  isBusy: isBusy(row),
});

// ---- 剧本 ----

interface ScriptEpisodeState {
  episode: HomeEpisode;
  /** 最近一次拆分任务。 */
  job: {
    id: string;
    status: string;
    problem: string;
    failedAt: Date | null;
    isDismissed: boolean;
  } | null;
  /** 最近一份还没有确认的拆分稿。已经确认过一份之后，不再催。 */
  draft: {
    id: string;
    scenes: number;
    shots: number;
    /** 什么时候收起的。收起之后又改过的不算，因为又有人在做它了。 */
    dismissedAt: Date | null;
  } | null;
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
    .select(['id', 'script_episode_id', 'status', 'problem'])
    .select((eb) =>
      eb
        .selectFrom('job_events as event')
        .select((one) => one.fn.max('event.created_at').as('at'))
        .whereRef('event.job_id', '=', 'jobs.id')
        .where('event.status', '=', 'failed')
        .as('failed_at'),
    )
    .where('script_episode_id', '=', anyOf(ids))
    .where(isPartialSplit, '=', false)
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
  // 换剧本时用来更新已有的一集的，也不用再拆。
  const used = await db
    .selectFrom('episodes')
    .select('script_episode_id')
    .where('script_episode_id', '=', anyOf(ids))
    .execute();
  const isUsed = (id: string) => used.some((one) => one.script_episode_id === id);
  const draftsOf = Map.groupBy(drafts, (draft) => draft.script_episode_id);
  const waiting = [...draftsOf.values()].flatMap((own) =>
    own[0] && own.every((draft) => draft.confirmed_at === null) && !isUsed(own[0].script_episode_id)
      ? own[0]
      : [],
  );
  const contents = await db
    .selectFrom('breakdown_versions as version')
    .innerJoin('breakdowns as draft', (join) =>
      join
        .onRef('draft.id', '=', 'version.breakdown_id')
        .onRef('draft.version', '=', 'version.version'),
    )
    .select(['draft.id', 'draft.script_episode_id', 'version.content', 'version.created_at'])
    .where('draft.id', '=', anyOf(waiting.map((draft) => draft.id)))
    .execute();
  const dismissed = await db
    .selectFrom('dismissed_reminders')
    .select(['job_id', 'breakdown_id', 'created_at'])
    .where((eb) =>
      eb.or([
        eb('job_id', '=', anyOf(jobs.map((job) => job.id))),
        eb('breakdown_id', '=', anyOf(waiting.map((draft) => draft.id))),
      ]),
    )
    .execute();
  const dismissedAt = new Map(
    dismissed.map((row) => [row.job_id ?? row.breakdown_id, row.created_at]),
  );
  const states = episodes.map((row) => {
    const found = contents.find((one) => one.script_episode_id === row.id);
    const job = jobs.find((one) => one.script_episode_id === row.id);
    const hiddenAt = found && dismissedAt.get(found.id);
    return {
      workId: row.work_id,
      episode: toEpisode(row),
      job: job ? { ...job, failedAt: job.failed_at, isDismissed: dismissedAt.has(job.id) } : null,
      draft: found
        ? {
            id: found.id,
            scenes: found.content.scenes.length,
            shots: shotsOf(found.content).length,
            dismissedAt: hiddenAt && hiddenAt >= found.created_at ? hiddenAt : null,
          }
        : null,
      isConfirmed:
        isUsed(row.id) || (draftsOf.get(row.id) ?? []).some((draft) => draft.confirmed_at !== null),
    };
  });
  return Map.groupBy(states, (state) => state.workId);
}

const isRunning = ({ job }: ScriptEpisodeState) =>
  job?.status === 'queued' || job?.status === 'submitting';
/**
 * 最近一次没有拆成，手上也没有能用的拆分稿。拆分稿收起之后才失败的也算，因为收起说明不打算用它；
 * 收起之前就失败的不算，免得刚收起一件又冒出一件。
 */
const isFailed = ({ job, draft, isConfirmed }: ScriptEpisodeState) => {
  if (job?.status !== 'failed' || isConfirmed) return false;
  if (!draft) return true;
  return draft.dismissedAt !== null && job.failedAt !== null && job.failedAt > draft.dismissedAt;
};

function stateOfScript(
  episodes: ScriptEpisodeState[] = [],
): Omit<Extract<WorkPosition, { kind: 'script' }>, 'kind'> {
  const draft = episodes.find((one) => one.draft?.dismissedAt === null);
  const failed = episodes.find(isFailed);
  const running = episodes.find(isRunning);
  const at = (state: 'draft' | 'failed' | 'running' | 'imported', one: ScriptEpisodeState) => ({
    state,
    scriptEpisodeId: one.episode.id,
  });
  if (draft) return at('draft', draft);
  if (failed) return at('failed', failed);
  if (running) return at('running', running);
  // 收起的拆分稿仍然能用，只是不催。
  const hidden = episodes.find((one) => one.draft);
  if (hidden) return at('draft', hidden);
  return episodes[0] ? at('imported', episodes[0]) : { state: 'none', scriptEpisodeId: null };
}

// ---- 等人处理的事 ----

/**
 * 跨作品汇总，要紧的在前：和钱有关的，没有拆成和没有生成成功的，拆分稿，待选用，可能过期，挡住
 * 生成的未定稿。同一类里最近改过的作品在前。同一集里的合成一件，不然一集就能占满整列。
 */
/** agent 提的、还能批准的，先提的在前。 */
async function readPendingApprovals(db: Kysely<Database>) {
  const rows = await db
    .selectFrom('agent_approvals as approval')
    .innerJoin('agent_activities as activity', 'activity.id', 'approval.activity_id')
    .innerJoin('agent_sessions as session', 'session.id', 'activity.session_id')
    .select(['approval.id', 'approval.work_id', 'approval.kind', 'approval.items'])
    .select(['approval.cents', 'session.client'])
    .where('approval.status', '=', 'pending')
    .where('approval.expires_at', '>', sql<Date>`now()`)
    .orderBy('approval.created_at')
    .execute();
  return rows.map(({ id, work_id, kind, items, cents, client }) => ({
    workId: work_id,
    approvalId: id,
    agent: agentName(client),
    what: describeWhat(kind, items),
    cents,
    free: isFreeApproval(kind, items),
  }));
}

async function readTodos(
  db: Kysely<Database>,
  {
    works,
    episodes,
    shots,
    stages,
    failures,
    scripts,
    unfinished,
    options,
  }: {
    options: { withoutOpenings?: boolean };
    works: { id: string; name: string }[];
    episodes: EpisodeRow[];
    shots: ShotRow[];
    stages: ReadonlyMap<string, SegmentStage>;
    failures: readonly Failure[];
    scripts: ReadonlyMap<string, ScriptEpisodeState[]>;
    unfinished: readonly UnfinishedJob[];
  },
): Promise<HomeTodo[]> {
  const unapproved = await readUnapproved(db);
  const voices = await readMissingVoices(db, null, options);
  const jobsOf = Map.groupBy(unfinished, (job) => job.work_id);
  const episodesOf = Map.groupBy(episodes, (episode) => episode.work_id);
  const shotsOf = Map.groupBy(shots, (shot) => shot.episode_id);
  const failuresOf = Map.groupBy(
    failures.filter((failure) => !failure.isDismissed && !failure.endedByPerson),
    (failure) => failure.shotId,
  );

  const approvals = Map.groupBy(await readPendingApprovals(db), ({ workId }) => workId);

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
    /** 同一集里没有生成成功的，按镜头的先后。 */
    const failed = (episodesOf.get(id) ?? []).flatMap((episode): HomeTodo[] => {
      const inside = (shotsOf.get(episode.id) ?? []).flatMap((shot) =>
        (failuresOf.get(shot.id) ?? []).map(({ jobId, kind, problem, stopped }) => ({
          jobId,
          kind,
          problem,
          stopped,
          shot: toLink(shot),
        })),
      );
      if (inside.length === 0) return [];
      return [{ work, kind: 'failed', episode: toEpisode(episode), failures: inside }];
    });
    const waitingFor = (why: Attention): HomeTodo[] => {
      const rows = attention.filter((job) => job.why === why);
      const groups = Map.groupBy(rows, (row) => {
        // 一起确认，所以不管原因是不是一样，都合成一件。
        // 镜头删掉的只能取消，另外说。
        if (why === 'confirm') return `${why} ${row.shot_id === null}`;
        return why === 'paused' ? JSON.stringify([row.kind, row.simulated, row.problem]) : row.id;
      });
      return [...groups.values()].flatMap((alike) => {
        const [first] = alike;
        if (!first) return [];
        return {
          work,
          kind: 'job',
          jobs: alike.length,
          why,
          problem: why === 'confirm' ? describeConfirm(alike) : first.problem,
          job: toJob(first),
          cents: alike.reduce((sum, row) => sum + row.cost_cents, 0),
        };
      });
    };
    const blocking = unapproved.get(id);
    const silent = voices.get(id);
    return [
      ...ATTENTIONS.map(waitingFor),
      (approvals.get(id) ?? []).map(
        ({ workId, ...approval }): HomeTodo => ({ work, kind: 'approval', ...approval }),
      ),
      own.flatMap((state): HomeTodo[] => {
        const { episode: scriptEpisode, job } = state;
        if (!isFailed(state) || !job || job.isDismissed) return [];
        return [
          { work, kind: 'breakdown_failed', jobId: job.id, scriptEpisode, problem: job.problem },
        ];
      }),
      failed,
      own.flatMap(({ episode: scriptEpisode, draft }): HomeTodo[] => {
        if (!draft || draft.dismissedAt) return [];
        const { id: breakdownId, scenes, shots } = draft;
        return [{ work, kind: 'breakdown', breakdownId, scriptEpisode, scenes, shots }];
      }),
      waiting('to_select'),
      waiting('expired'),
      blocking ? [{ work, kind: 'unapproved', ...blocking } satisfies HomeTodo] : [],
      silent ? [{ work, kind: 'voices', ...silent } satisfies HomeTodo] : [],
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
    where not exists (select from standing_approvals where look_id = looks.id)
    union all
    select shots.work_id, shots.id, 'location', locations.id, locations.name
    from shots
    join scenes on scenes.id = shots.scene_id
    join locations on locations.id = scenes.location_id
    where not exists (select from standing_approvals where location_id = locations.id)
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

/**
 * 收起提醒，所有成员共用。重复收起没有影响，拆分稿改过、任务接着查之后又停下的，可以再收起。和钱有关的任务不能收起，
 * 所以只认已经失败的；认不出的编号直接忽略，因为可能刚被别人处理过。
 */
export async function dismissReminders(
  db: Kysely<Database>,
  { jobIds = [], breakdownIds = [] }: Dismissal,
  userId: string,
): Promise<void> {
  await sql`
    insert into dismissed_reminders (work_id, job_id, dismissed_by)
    select work_id, id, ${userId}::uuid from jobs
      where id = ${anyOf(jobIds)} and status = 'failed'
    on conflict (job_id) do update
      set created_at = excluded.created_at, dismissed_by = excluded.dismissed_by`.execute(db);
  await sql`
    insert into dismissed_reminders (work_id, breakdown_id, dismissed_by)
    select work_id, id, ${userId}::uuid from breakdowns
      where id = ${anyOf(breakdownIds)} and confirmed_at is null
    on conflict (breakdown_id) do update
      set created_at = excluded.created_at, dismissed_by = excluded.dismissed_by`.execute(db);
}
