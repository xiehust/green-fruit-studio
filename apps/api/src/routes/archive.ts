import type { Database } from '@green-fruit/db';
import { type ArchivedWorks, archiveSchema, type Restored } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import pg from 'pg';
import { currentUser } from '../access.ts';
import { archiveWorks, readArchivedWorks, restoreWorks } from '../archive.ts';
import { readConsistently } from '../consistent-read.ts';
import { ApiError } from '../errors.ts';

/** 归档、取回来，和看归档了哪些。删除只有网页能做，另外登记，见 deletion.ts。 */
export function archiveRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  app.get('/api/works/archived', async (): Promise<ArchivedWorks> => {
    return readConsistently(db, readArchivedWorks);
  });

  app.post('/api/works/archive', async (request) => {
    const { workIds } = archiveSchema.parse(request.body);
    return { works: await whenFree('归档', () => archiveWorks(db, workIds)) };
  });

  app.post('/api/works/restore', async (request): Promise<Restored> => {
    const { workIds } = archiveSchema.parse(request.body);
    return whenFree('取回来', () => restoreWorks(db, workIds, currentUser(request).id));
  });
}

const LOCK_NOT_AVAILABLE = '55P03';
const DEADLOCK = '40P01';
/** 要独占作品。等不到的，或者正好和别处互相等住的，整个撤销，请人再点一次。 */
export async function whenFree<T>(what: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof pg.DatabaseError)) throw error;
    if (error.code !== LOCK_NOT_AVAILABLE && error.code !== DEADLOCK) throw error;
    throw new ApiError(409, 'busy', `正好有内容在保存，没有${what}。等一会儿再点一次`);
  }
}
