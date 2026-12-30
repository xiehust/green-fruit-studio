import type { Database } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import { type WorkContents, workDeletionSchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { deleteWork, readContents, removeFiles } from '../deletion.ts';
import { whenFree } from './archive.ts';
import { idParamsSchema } from './settings.ts';

/**
 * 删除作品。只登记在网页那一份接口里，agent 的那一份没有，所以它怎么都删不了；要登录时，只有管理员能删。
 */
export function deletionRoutes(
  app: FastifyInstance,
  { db, media }: { db: Kysely<Database>; media: MediaStore },
) {
  const adminOnly = { config: { adminOnly: true } };
  const closing = new AbortController();
  let removing = Promise.resolve();
  /** 文件可能很多，不让人等。没有删完就关掉的，下次启动接着删。 */
  const removeInBackground = () => {
    const onProblem = (error: unknown) => app.log.error({ err: error }, '有文件没有删掉，下次再试');
    removing = removing
      .then(() => removeFiles(db, media, { signal: closing.signal, onProblem }))
      .catch(onProblem);
  };
  app.addHook('onListen', async () => removeInBackground());
  app.addHook('preClose', async () => {
    closing.abort();
    await removing;
  });

  app.get('/api/works/:id/contents', adminOnly, async (request): Promise<WorkContents> => {
    return readContents(db, idParamsSchema.parse(request.params).id);
  });

  app.post('/api/works/:id/deletion', adminOnly, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const { name } = workDeletionSchema.parse(request.body);
    await whenFree('删除', () => deleteWork(db, id, name));
    removeInBackground();
    return reply.code(204).send();
  });
}
