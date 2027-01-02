import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  lineTimeSchema,
  type Music,
  type MusicStudio,
  musicChoiceSchema,
  musicRequestSchema,
  songPartsSchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { readConsistently } from '../consistent-read.ts';
import { violatesUnique } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import {
  changeLineTime,
  chooseMusic,
  isPartsPending,
  planMusic,
  planParts,
  readMusicStudio,
} from '../music.ts';
import { submit, submitOnce } from '../submission.ts';
import { idParamsSchema } from './settings.ts';

/** 在 studio 里做音乐，见 ADR 0040。上传和删除在 final-cuts.ts，取消用任务自己的接口，真的去做的是后台。 */
export function musicRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: ModelRuntime },
) {
  const read = (workId: string): Promise<MusicStudio> =>
    readConsistently(db, (snapshot) => readMusicStudio(snapshot, runtime, workId));

  app.get('/api/works/:id/music', async (request): Promise<MusicStudio> => {
    return read(idParamsSchema.parse(request.params).id);
  });

  /** 出几首歌，或者几段配乐。 */
  app.post('/api/works/:id/music/pieces', async (request, reply): Promise<MusicStudio> => {
    const { id: workId } = idParamsSchema.parse(request.params);
    const input = musicRequestSchema.parse(request.body);
    await requireWork(workId);
    const isNew = await submitOnce(db, input.requestId, async () =>
      submit(db, {
        ...{ requestId: input.requestId, workId, userId: currentUser(request).id },
        agent: request.agent,
        jobs: await planMusic(db, runtime, input),
      }),
    );
    if (isNew) reply.code(201);
    return read(workId);
  });

  /** 选用一首。 */
  app.post('/api/works/:id/music/choices', async (request, reply): Promise<Music> => {
    const { id: workId } = idParamsSchema.parse(request.params);
    const choice = musicChoiceSchema.parse(request.body);
    const { music, created } = await chooseMusic(db, workId, currentUser(request).id, choice);
    if (created) reply.code(201);
    return music;
  });

  /** 给一首歌对歌词、分人声。 */
  app.post('/api/musics/:id/parts', async (request, reply): Promise<MusicStudio> => {
    const { id: musicId } = idParamsSchema.parse(request.params);
    const { requestId, lyrics } = songPartsSchema.parse(request.body);
    const { workId, jobs } = await planParts(db, runtime, musicId, lyrics);
    const isNew = await submitOnce(db, requestId, async () => {
      if (await isPartsPending(db, [musicId])) throw pending();
      await submit(db, {
        ...{ requestId, workId, userId: currentUser(request).id, agent: request.agent, jobs },
      }).catch((error) => {
        // 两边几乎同时点了。
        if (violatesUnique(error, 'jobs_one_pending_song_parts')) throw pending();
        throw error;
      });
    });
    if (isNew) reply.code(201);
    return read(workId);
  });
  /** 主人听着改一句几时唱。字幕、切点吸到哪里，都照它。 */
  app.patch('/api/musics/:id/lines', async (request): Promise<MusicStudio> => {
    const { id } = idParamsSchema.parse(request.params);
    return read(await changeLineTime(db, id, lineTimeSchema.parse(request.body)));
  });

  const pending = () => new ApiError(409, 'not_ready', '这首歌正在对，等它做好再说');

  async function requireWork(id: string) {
    const work = await db
      .selectFrom('works')
      .select('id')
      .where('id', '=', id)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!work) throw new ApiError(404, 'not_found', '没有这部作品');
  }
}
