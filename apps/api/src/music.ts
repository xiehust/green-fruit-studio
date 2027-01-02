import { randomInt } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import { type NewMusicJob, readJobs } from '@green-fruit/jobs';
import {
  findMusicModel,
  LISTENING_MAX_MS,
  LISTENING_MODEL,
  MUSIC_MODELS,
  type MusicInput,
  type MusicModel,
  SEED_MAX,
} from '@green-fruit/models';
import { checkVideoModel, type ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  isSelfHosted,
  type LibraryMusic,
  type lineTimeSchema,
  MUSIC_MAKES_LABELS,
  MUSICS_MAX,
  type Music,
  type MusicMakes,
  type MusicModelOption,
  type MusicPiece,
  type MusicStudio,
  type musicRequestSchema,
  retimeLine,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import type { z } from 'zod';
import { anyOf } from './any-of.ts';
import { createOnce } from './create-once.ts';
import { ApiError, archivedError } from './errors.ts';
import { readMusics } from './final-cuts.ts';
import { readCarried } from './song-cut.ts';

/*
 * 在 studio 里做音乐，见 ADR 0040：出歌、出配乐，选用，给歌对歌词、分人声。都不属于哪个镜头，只属于作品。
 */

type Db = Kysely<Database>;
type MusicRequest = z.output<typeof musicRequestSchema>;
const notReady = (message: string) => new ApiError(409, 'not_ready', message);

/** 现在能不能用这个模型，用哪个供应商。不能用时返回可以直接显示的原因。 */
function checkModel(db: Db, runtime: ModelRuntime, { protocol, label }: MusicModel) {
  // 接别家收费的时候，在这里按它的接口另外查。
  if (!isSelfHosted(protocol)) return { problem: `还不能用 ${label}` };
  return checkVideoModel(db, runtime, { protocol, label });
}

export const readMusicModels = (db: Db, runtime: ModelRuntime): Promise<MusicModelOption[]> =>
  Promise.all(
    MUSIC_MODELS.map(async (one) => {
      const checked = await checkModel(db, runtime, one);
      const { model, label, makes, free, cents, protocol, priceNote } = one;
      const problem = 'problem' in checked ? checked.problem : null;
      return { id: model, label, makes, free, cents, protocol, priceNote, problem };
    }),
  );

/** “音乐”页的全部内容。 */
export async function readMusicStudio(
  db: Db,
  runtime: ModelRuntime,
  workId: string,
): Promise<MusicStudio> {
  const work = await db
    .selectFrom('works')
    .select(['id', 'name', 'work_kind'])
    .where('id', '=', workId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!work) throw new ApiError(404, 'not_found', '没有这部作品');
  const rows = await db
    .selectFrom('jobs')
    .leftJoin('musics', 'musics.job_id', 'jobs.id')
    .select(['jobs.id', 'jobs.kind', 'jobs.request_item', 'jobs.input', 'musics.id as music_id'])
    .where('jobs.work_id', '=', workId)
    .where('jobs.kind', 'in', ['song', 'score'])
    .execute();
  const jobs = await readJobs(db, { ids: rows.map(({ id }) => id) });
  const details = await readDetails(db, workId);
  // 一批是同一时间交的，里面照编号。
  const startOf = new Map<string, string>();
  for (const { requestId, createdAt } of jobs) startOf.set(requestId, createdAt);
  const pieces = rows
    .flatMap((row): MusicPiece[] => {
      const job = jobs.find(({ id }) => id === row.id);
      if (!job) return [];
      const input = row.input as MusicInput;
      const own = job.result && details.get(job.result.mediaId);
      return [
        {
          ...{ job, makes: row.kind as MusicMakes, number: Number(row.request_item) },
          ...{ name: input.name, lyrics: input.lyrics || null, style: input.style },
          ...{ seed: input.seed, timing: own?.timing ?? null, timingProblem: own?.problem ?? '' },
          notes: own?.notes ?? '',
          musicId: row.music_id,
        },
      ];
    })
    .toSorted(
      (a, b) =>
        (startOf.get(b.job.requestId) ?? '').localeCompare(startOf.get(a.job.requestId) ?? '') ||
        a.job.requestId.localeCompare(b.job.requestId) ||
        a.number - b.number,
    );
  return {
    workId: work.id,
    workName: work.name,
    mv: work.work_kind === 'mv' ? await readMv(db, workId) : null,
    models: await readMusicModels(db, runtime),
    pieces,
    musics: await readLibrary(db, workId, details),
  };
}

async function readMv(db: Db, workId: string): Promise<MusicStudio['mv']> {
  const row = await db
    .selectFrom('episodes')
    .select('id')
    .select(
      sql<number>`(select count(*)::int from song_spans where episode_id = episodes.id)`.as(
        'shots',
      ),
    )
    .where('work_id', '=', workId)
    .executeTakeFirst();
  return row ? { episodeId: row.id, shots: row.shots, ...(await readCarried(db, row.id)) } : null;
}

async function readDetails(db: Db, workId: string) {
  const rows = await db
    .selectFrom('song_details')
    .select(['media_id', 'lyrics', 'timing', 'problem', 'notes', 'vocals_id', 'accompaniment_id'])
    .where('work_id', '=', workId)
    .execute();
  return new Map(rows.map((row) => [row.media_id, row]));
}

async function readLibrary(
  db: Db,
  workId: string,
  details: Awaited<ReturnType<typeof readDetails>>,
): Promise<LibraryMusic[]> {
  const musics = await readMusics(db, workId);
  const sources = await db
    .selectFrom('musics')
    .select(['id', 'job_id'])
    .where('work_id', '=', workId)
    .execute();
  const users = await db
    .selectFrom('final_cuts as cut')
    .innerJoin('episodes', 'episodes.id', 'cut.episode_id')
    .select(['episodes.id', 'episodes.title', sql<string>`cut.music_id`.as('music_id')])
    .select(
      sql<number>`(select count(*)::int from episodes as other
        where other.work_id = episodes.work_id and other.position <= episodes.position)`.as(
        'number',
      ),
    )
    .where('cut.work_id', '=', workId)
    .where(sql<boolean>`cut.music_id is not null`)
    .orderBy('episodes.position')
    .execute();
  // 每一段只看最近的一次。
  const latest = await db
    .selectFrom('jobs')
    .distinctOn('music_id')
    .select(['id', 'music_id', 'status'])
    .where('work_id', '=', workId)
    .where('kind', '=', 'song_parts')
    .where('music_id', 'is not', null)
    .orderBy('music_id')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const unfinished = latest.filter(
    ({ status }) => status !== 'succeeded' && status !== 'cancelled',
  );
  const partsJobs = await readJobs(db, { ids: unfinished.map(({ id }) => id) });
  return musics.map((music) => {
    const own = details.get(music.mediaId);
    const jobId = unfinished.find(({ music_id }) => music_id === music.id)?.id;
    return {
      ...music,
      jobId: sources.find(({ id }) => id === music.id)?.job_id ?? null,
      lyrics: own?.lyrics ?? null,
      timing: own?.timing ?? null,
      parts:
        own?.vocals_id && own.accompaniment_id
          ? { vocalsId: own.vocals_id, accompanimentId: own.accompaniment_id }
          : null,
      partsJob: partsJobs.find(({ id }) => id === jobId) ?? null,
      usedBy: users
        .filter(({ music_id }) => music_id === music.id)
        .map(({ id, number, title }) => ({ id, number, title })),
    };
  });
}

/** 一首一个任务，只有种子不同。 */
export async function planMusic(
  db: Db,
  runtime: ModelRuntime,
  request: MusicRequest,
): Promise<NewMusicJob[]> {
  const model = findMusicModel(request.model);
  if (model?.makes !== request.makes) {
    const what = MUSIC_MAKES_LABELS[request.makes];
    throw new ApiError(400, 'invalid_input', `没有这个做${what}的模型，请刷新页面再选`);
  }
  const checked = await checkModel(db, runtime, model);
  if ('problem' in checked) throw notReady(checked.problem);
  if (request.cents !== model.cents) {
    throw new ApiError(409, 'quote_changed', '价格刚刚变了，没有提交。请看过最新的再确认');
  }
  const { name, count } = request;
  const content =
    request.makes === 'song'
      ? { lyrics: request.lyrics, style: request.style, seconds: null }
      : { lyrics: '', style: request.description, seconds: request.seconds };
  return Array.from({ length: count }, (_, index) => ({
    ...newJob(model, checked.providerId),
    item: String(index + 1),
    kind: request.makes,
    musicId: null,
    input: {
      ...{ title: `${name} · ${index + 1} 号`, name, ...content, source: null },
      // 机器写谱时从这个种子起往后试几个，所以离上限远一些。
      ...{ seed: randomInt(1, SEED_MAX - 1000), scenario: 'success' },
    },
  }));
}

const newJob = (model: MusicModel, providerId: string | null) => ({
  model: { model: model.model, label: model.label, simulated: false },
  providerId,
  estimatedCents: model.cents,
});

/** 选用一首：在音乐里加一段，和候选是同一个文件。已经选过的返回原来那一段。 */
export async function chooseMusic(
  db: Db,
  workId: string,
  userId: string,
  { jobId, name }: { jobId: string; name?: string | undefined },
): Promise<{ music: Music; created: boolean }> {
  const row = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', 'file.job_id', 'jobs.id')
    .select(['jobs.input', 'file.media_id'])
    .where('jobs.id', '=', jobId)
    .where('jobs.work_id', '=', workId)
    .where('jobs.kind', 'in', ['song', 'score'])
    .where('jobs.status', '=', 'succeeded')
    .where('file.role', '=', 'result')
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这一首，可能还没有做好');
  const find = async () => {
    const own = await db
      .selectFrom('musics')
      .select('id')
      .where('job_id', '=', jobId)
      .executeTakeFirst();
    return own && (await readMusics(db, workId)).find(({ id }) => id === own.id);
  };
  const { row: music, created } = await createOnce(
    '音乐',
    async () => {
      if (await find()) return undefined;
      const { count } = await db
        .selectFrom('musics')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .where('work_id', '=', workId)
        .executeTakeFirstOrThrow();
      if (Number(count) >= MUSICS_MAX) {
        throw notReady(`一部作品最多留 ${MUSICS_MAX} 段音乐，请先删掉不用的`);
      }
      const inserted = await db
        .insertInto('musics')
        .values({
          // 一首只有一段，所以用任务的编号就不会重复。
          ...{ request_id: jobId, job_id: jobId, work_id: workId, created_by: userId },
          ...{ name: name ?? (row.input as MusicInput).title, media_id: row.media_id },
        })
        .onConflict((conflict) => conflict.column('job_id').doNothing())
        .returning('id')
        .executeTakeFirst();
      return inserted && (await find());
    },
    find,
  );
  return { music, created };
}

/** 给一首歌对歌词、分人声。lyrics 不填就用它原来的。 */
export async function planParts(
  db: Db,
  runtime: ModelRuntime,
  musicId: string,
  lyrics: string | undefined,
): Promise<{ workId: string; jobs: NewMusicJob[] }> {
  const row = await db
    .selectFrom('musics')
    .innerJoin('media_files as media', 'media.id', 'musics.media_id')
    .leftJoin('song_details as own', 'own.media_id', 'musics.media_id')
    .leftJoin('jobs', 'jobs.id', 'musics.job_id')
    .select(['musics.work_id', 'musics.name', 'musics.media_id', 'media.duration_ms'])
    .select(['own.lyrics', 'jobs.kind'])
    .where('musics.id', '=', musicId)
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这段音乐，可能已经删掉了');
  if (row.kind === 'score') throw notReady('配乐里没有人唱，没有歌词要对');
  const words = lyrics ?? row.lyrics;
  if (!words) throw notReady('请先写上歌词，才知道哪里在唱什么');
  if ((row.duration_ms ?? 0) > LISTENING_MAX_MS) {
    throw notReady(`歌太长，最多 ${LISTENING_MAX_MS / 60_000} 分钟才能对歌词`);
  }
  const checked = await checkModel(db, runtime, LISTENING_MODEL);
  if ('problem' in checked) throw notReady(checked.problem);
  return {
    workId: row.work_id,
    jobs: [
      {
        ...newJob(LISTENING_MODEL, checked.providerId),
        ...{ item: '', kind: 'song_parts', musicId },
        input: {
          ...{ title: row.name, name: row.name, lyrics: words, style: '', seconds: null },
          ...{ seed: 1, source: { musicId, mediaId: row.media_id }, scenario: 'success' },
        },
      },
    ],
  };
}

/** 改一句几时唱，返回是哪部作品的。时间跟着声音文件走，后台也写那张表，所以归档了没有要在这里看。 */
export async function changeLineTime(
  db: Db,
  musicId: string,
  { index, was, startMs, endMs }: z.output<typeof lineTimeSchema>,
): Promise<string> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('musics')
      .innerJoin('works', 'works.id', 'musics.work_id')
      .innerJoin('song_details as own', 'own.media_id', 'musics.media_id')
      .select(['musics.work_id', 'works.archived_at', 'own.media_id', 'own.timing'])
      .where('musics.id', '=', musicId)
      .forUpdate('own')
      // 正在归档的，等它归档完再看。
      .forShare('works')
      .executeTakeFirst();
    if (!row?.timing) throw notReady('这首歌还没有对过歌词，没有时间可以改');
    if (row.archived_at) throw archivedError();
    const now = row.timing.lines[index];
    if (now?.startMs === startMs && now.endMs === endMs) return row.work_id;
    if (now?.startMs !== was.startMs || now.endMs !== was.endMs) {
      const message = '这一句的时间刚在别处改过，没有改。请看过现在的再决定';
      throw new ApiError(409, 'version_conflict', message);
    }
    const timing = retimeLine(row.timing, index, { startMs, endMs });
    if (typeof timing === 'string') throw new ApiError(400, 'invalid_input', timing);
    await trx
      .updateTable('song_details')
      .set({ timing: JSON.stringify(timing), updated_at: new Date() })
      .where('media_id', '=', row.media_id)
      .execute();
    return row.work_id;
  });
}

/** 正在对的那一次还没有结果。 */
export const isPartsPending = async (db: Db, musicIds: readonly string[]): Promise<boolean> =>
  (await db
    .selectFrom('jobs')
    .select('id')
    .where('kind', '=', 'song_parts')
    .where('music_id', '=', anyOf(musicIds))
    .where('status', 'in', ['queued', 'submitting', 'unknown', 'downloading', 'download_failed'])
    .executeTakeFirst()) !== undefined;
