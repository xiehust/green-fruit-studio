import type { Database } from '@green-fruit/db';
import { isWorkerRunning, readBudget, readJobs } from '@green-fruit/jobs';
import {
  BREAKDOWN_PROMPT_VERSION,
  type BreakdownInput,
  estimateUsage,
  maxBreakdownCents,
  segmentLimitsOf,
  textCents,
  writeBreakdownRequest,
} from '@green-fruit/models';
import type { TextRuntime } from '@green-fruit/models/text';
import {
  type BreakdownSummary,
  checkBreakdown,
  type KnownSettings,
  parseEpisodeHeading,
  readSource,
  SCRIPT_EPISODE_MAX_LENGTH,
  SCRIPT_EPISODES_MAX,
  SCRIPT_MAX_LENGTH,
  type Script,
  type ScriptEpisode,
  type ScriptEpisodeSummary,
  type ScriptFormat,
  type SegmentLimits,
  shotsOf,
  splitEpisodes,
  type TextModelQuote,
  type WorkScripts,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { readConsistently } from './consistent-read.ts';
import { ApiError } from './errors.ts';
import { fingerprintOf } from './freshness.ts';
import { findWork } from './routes/settings.ts';
import { requireSeries } from './song-cut.ts';
import { type ChosenTextModel, chooseTextModel } from './text-model.ts';
import { readVideoDefaults } from './video-models.ts';

const lengthOf = (paragraphs: readonly string[]) =>
  paragraphs.reduce((sum, text) => sum + [...text.replace(/\s/g, '')].length, 0);

export interface NewScript {
  requestId: string;
  name: string;
  format: ScriptFormat;
  content: string;
  notes: string[];
}

/** 分集、分段，原样保存。同一个请求编号只保存一次。 */
export async function importScript(
  db: Kysely<Database>,
  { workId, userId, script }: { workId: string; userId: string; script: NewScript },
): Promise<{ id: string; created: boolean }> {
  const { requestId, name, format, content, notes } = script;
  const existing = await findByRequestId(db, requestId);
  if (existing) return { id: existing.id, created: false };
  await requireSeries(
    db,
    { works: workId },
    'MV 跟着歌走，没有剧本。先在“歌”里写词、选歌，再照歌切镜头',
  );

  // 数据库存不了这两种，悄悄换掉又会改动原文，所以不收。
  if (content.includes('\0') || !content.isWellFormed()) {
    throw new ApiError(400, 'invalid_input', '剧本里有无法保存的字符，请检查原文');
  }
  if (content.length > SCRIPT_MAX_LENGTH) {
    const message = `剧本太长，一次最多 ${SCRIPT_MAX_LENGTH / 10_000} 万字，请分几次导入`;
    throw new ApiError(400, 'invalid_input', message);
  }
  const episodes = splitEpisodes(content);
  const [only, ...others] = episodes;
  // 文件叫“第 1 集 重逢.docx”，里面没有写标题时，用文件名里的。
  if (only && others.length === 0) {
    only.title ||= parseEpisodeHeading(name.replace(/\.[a-z0-9]+$/i, ''))?.title ?? '';
  }
  if (episodes.length === 0) throw new ApiError(400, 'invalid_input', '里面没有文字');
  if (episodes.length > SCRIPT_EPISODES_MAX) {
    const message = `一次最多导入 ${SCRIPT_EPISODES_MAX} 集，请分几次导入`;
    throw new ApiError(400, 'invalid_input', message);
  }
  for (const [index, { paragraphs }] of episodes.entries()) {
    // 空白也算，否则几十万个空格能绕过去。
    const length = paragraphs.reduce((sum, text) => sum + text.length, 0);
    if (length <= SCRIPT_EPISODE_MAX_LENGTH) continue;
    const which = episodes.length > 1 ? `第 ${index + 1} 集` : '剧本';
    const blanks = paragraphs.reduce((sum, text) => sum + (text.match(/\s/g)?.length ?? 0), 0);
    const counted = blanks > 0 ? `（空格也算，有 ${blanks} 个）` : '';
    const advice =
      length - blanks <= SCRIPT_EPISODE_MAX_LENGTH
        ? '请删掉多余的空格'
        : '请加上“第 1 集”“第 2 集”这样的标题，分成几集';
    const message = `${which}有 ${length} 字${counted}，一集最多 ${SCRIPT_EPISODE_MAX_LENGTH} 字。${advice}`;
    throw new ApiError(400, 'invalid_input', message);
  }

  const created = await db.transaction().execute(async (trx) => {
    const row = await trx
      .insertInto('scripts')
      .values({
        request_id: requestId,
        work_id: workId,
        name,
        format,
        content,
        notes,
        created_by: userId,
      })
      .onConflict((conflict) => conflict.column('request_id').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!row) return null;
    await trx
      .insertInto('script_episodes')
      .values(
        episodes.map(({ title, paragraphs }, index) => ({
          work_id: workId,
          script_id: row.id,
          position: index + 1,
          title,
          paragraphs: JSON.stringify(paragraphs),
        })),
      )
      .execute();
    return row;
  });
  const row = created ?? (await findByRequestId(db, requestId));
  if (!row) throw new Error('剧本没有写入，也找不到已有的记录');
  return { id: row.id, created: created !== null };
}

const findByRequestId = (db: Kysely<Database>, requestId: string) =>
  db.selectFrom('scripts').select('id').where('request_id', '=', requestId).executeTakeFirst();

// ---- 读取 ----

export const readWorkScripts = (
  db: Kysely<Database>,
  runtime: TextRuntime,
  workId: string,
): Promise<WorkScripts> =>
  readConsistently(db, async (snapshot) => {
    const model = await chooseTextModel(snapshot, runtime);
    return {
      work: await findWork(snapshot, workId),
      scripts: await readScripts(snapshot, { workId }, model),
      model: toQuote(model),
      budget: await readBudget(snapshot, workId),
      workerRunning: await isWorkerRunning(snapshot),
    };
  });

export async function findScript(
  db: Kysely<Database>,
  runtime: TextRuntime,
  id: string,
): Promise<Script> {
  return readConsistently(db, async (snapshot) => {
    const [script] = await readScripts(snapshot, { id }, await chooseTextModel(snapshot, runtime));
    if (!script) throw new ApiError(404, 'not_found', '没有这份剧本');
    return script;
  });
}

export const findScriptEpisode = (
  db: Kysely<Database>,
  runtime: TextRuntime,
  id: string,
): Promise<ScriptEpisode> =>
  readConsistently(db, async (snapshot) => {
    const row = await snapshot
      .selectFrom('script_episodes as episode')
      .innerJoin('scripts', 'scripts.id', 'episode.script_id')
      .select(['episode.script_id', 'episode.paragraphs', 'episode.work_id'])
      .where('episode.id', '=', id)
      .executeTakeFirst();
    const model = await chooseTextModel(snapshot, runtime);
    const [script] = row ? await readScripts(snapshot, { id: row.script_id }, model) : [];
    const summary = script?.episodes.find((episode) => episode.id === id);
    if (!row || !script || !summary) throw new ApiError(404, 'not_found', '没有这一集剧本');
    const { name, format, notes } = script;
    return {
      ...summary,
      work: await findWork(snapshot, row.work_id),
      script: { id: script.id, name, format, notes },
      paragraphs: row.paragraphs,
      jobs: await readJobs(snapshot, { scriptEpisodeId: id }),
      model: toQuote(model),
      workerRunning: await isWorkerRunning(snapshot),
    };
  });

async function readScripts(
  db: Kysely<Database>,
  filter: { workId: string } | { id: string },
  model: ChosenTextModel,
): Promise<Script[]> {
  const query = db
    .selectFrom('scripts')
    .innerJoin('users', 'users.id', 'scripts.created_by')
    .select(['scripts.id', 'scripts.work_id', 'name', 'format', 'notes', 'scripts.created_at'])
    .select('users.username')
    .orderBy('scripts.created_at', 'desc')
    .orderBy('scripts.id', 'desc');
  const scripts = await ('id' in filter
    ? query.where('scripts.id', '=', filter.id)
    : query.where('scripts.work_id', '=', filter.workId)
  ).execute();
  const [first] = scripts;
  if (!first) return [];
  const episodes = await db
    .selectFrom('script_episodes')
    .selectAll()
    .where(
      'script_id',
      'in',
      scripts.map((script) => script.id),
    )
    .orderBy('position')
    .execute();
  const jobs = await readJobs(db, { workId: first.work_id, kind: 'breakdown' });
  const known = await readKnown(db, first.work_id);
  const { videoModel } = await readVideoDefaults(db, first.work_id);
  const breakdowns = await readSummaries(db, episodes, known, segmentLimitsOf(videoModel));

  const users = await db
    .selectFrom('episodes')
    .select(['id', 'script_episode_id'])
    .where('work_id', '=', first.work_id)
    .where('script_episode_id', 'is not', null)
    .execute();

  const toSummary = (row: (typeof episodes)[number]): ScriptEpisodeSummary => {
    // 没有填单价时不显示金额。
    const quote = model.price && toInput(row, known, model);
    return {
      id: row.id,
      order: row.position,
      title: row.title,
      characters: lengthOf(row.paragraphs),
      estimatedCents: quote?.cents ?? null,
      maxCents: quote?.maxCents ?? null,
      job: jobs.find((job) => job.scriptEpisodeId === row.id && job.paragraphs === null) ?? null,
      breakdowns: breakdowns.get(row.id) ?? [],
      usedBy: users.find((one) => one.script_episode_id === row.id)?.id ?? null,
    };
  };
  return scripts.map((script) => ({
    id: script.id,
    name: script.name,
    format: script.format,
    notes: script.notes,
    createdAt: script.created_at.toISOString(),
    createdBy: script.username,
    episodes: episodes.filter((episode) => episode.script_id === script.id).map(toSummary),
  }));
}

async function readSummaries(
  db: Kysely<Database>,
  episodes: readonly { id: string; paragraphs: string[] }[],
  known: KnownSettings,
  limits: SegmentLimits,
): Promise<Map<string, BreakdownSummary[]>> {
  const rows = await db
    .selectFrom('breakdowns as draft')
    .innerJoin('breakdown_versions as latest', (join) =>
      join
        .onRef('latest.breakdown_id', '=', 'draft.id')
        .onRef('latest.version', '=', 'draft.version'),
    )
    .innerJoin('jobs', 'jobs.id', 'draft.job_id')
    .select([
      'draft.id',
      'draft.job_id',
      'draft.script_episode_id',
      'draft.created_at',
      'draft.version',
    ])
    .select(['draft.episode_id', 'latest.content', 'jobs.model_label', 'jobs.simulated'])
    .where(
      'draft.script_episode_id',
      'in',
      episodes.map((episode) => episode.id),
    )
    .orderBy('draft.created_at', 'desc')
    .orderBy('draft.id', 'desc')
    .execute();
  const summaries = Map.groupBy(rows, (row) => row.script_episode_id);
  const countBlocking = (row: (typeof rows)[number]) => {
    const { paragraphs = [] } = episodes.find(({ id }) => id === row.script_episode_id) ?? {};
    const { content } = row;
    const source = readSource(paragraphs);
    const issues = checkBreakdown({ source, content, known, limits });
    return issues.filter((issue) => issue.blocking).length;
  };
  return new Map(
    [...summaries].map(([id, drafts]) => [
      id,
      drafts.map((row) => ({
        id: row.id,
        jobId: row.job_id,
        createdAt: row.created_at.toISOString(),
        modelLabel: row.model_label,
        simulated: row.simulated,
        version: row.version,
        scenes: row.content.scenes.length,
        shots: shotsOf(row.content).length,
        blocking: row.episode_id ? 0 : countBlocking(row),
        episodeId: row.episode_id,
      })),
    ]),
  );
}

/** 作品里已有的角色、造型和地点。 */
export async function readKnown(db: Kysely<Database>, workId: string): Promise<KnownSettings> {
  const characters = await db
    .selectFrom('characters')
    .select(['id', 'name', 'aliases', 'disabled_at'])
    .where('work_id', '=', workId)
    .orderBy('id')
    .execute();
  const looks = await db
    .selectFrom('looks')
    .select(['id', 'character_id', 'name', 'disabled_at'])
    .where('work_id', '=', workId)
    .orderBy('id')
    .execute();
  const locations = await db
    .selectFrom('locations')
    .select(['id', 'name', 'disabled_at'])
    .where('work_id', '=', workId)
    .orderBy('id')
    .execute();
  const toItem = <T extends { id: string; name: string; disabled_at: Date | null }>(row: T) => ({
    id: row.id,
    name: row.name,
    disabled: row.disabled_at !== null,
  });
  return {
    characters: characters.map((row) => ({
      ...toItem(row),
      aliases: row.aliases,
      looks: looks.filter((look) => look.character_id === row.id).map(toItem),
    })),
    locations: locations.map(toItem),
  };
}

// ---- 提交 ----

export const toQuote = ({
  id,
  model,
  label,
  simulated,
  price,
  problem,
}: ChosenTextModel): TextModelQuote => ({
  modelLabel: label,
  simulated,
  priced: price !== null,
  problem,
  fingerprint: fingerprintOf([id, model, simulated, price, BREAKDOWN_PROMPT_VERSION]),
});

/** 提交时存进任务的完整快照，预计的花费，以及最多可能花多少。 */
export function toInput(
  { title, paragraphs }: { title: string; paragraphs: string[] },
  known: KnownSettings,
  { price }: Pick<ChosenTextModel, 'price'>,
  /** 只拆这几段，从 1 开始。 */
  only?: number[],
): { input: BreakdownInput; cents: number; maxCents: number } {
  const chosen = only ? only.map((number) => paragraphs[number - 1] ?? '') : paragraphs;
  const request = writeBreakdownRequest({
    source: readSource(chosen),
    known,
    isPartial: only !== undefined,
  });
  return {
    input: {
      ...(only ? { only } : {}),
      title,
      paragraphs: chosen,
      known,
      promptVersion: BREAKDOWN_PROMPT_VERSION,
      request,
      price,
    },
    cents: textCents(price, estimateUsage(request)),
    maxCents: maxBreakdownCents(price, request),
  };
}
