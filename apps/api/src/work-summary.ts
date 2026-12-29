import type { Database } from '@green-fruit/db';
import { readBudget } from '@green-fruit/jobs';
import { ACTIVE_STATUSES, activityOf, type WorkSummary } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { readReferences } from './references.ts';
import { findWork } from './routes/settings.ts';

/** 顶栏在每个页面都要显示，所以单独读一份，不用读完整的任务和设定。 */
export async function readWorkSummary(db: Kysely<Database>, id: string): Promise<WorkSummary> {
  const work = await findWork(db, id);
  const episodes = await db
    .selectFrom('episodes')
    .select(['id', 'title'])
    .where('work_id', '=', id)
    .orderBy('position')
    .execute();
  const active = await db
    .selectFrom('jobs')
    .select(['status', 'video_mode as mode'])
    .distinct()
    .where('work_id', '=', id)
    .where('status', 'in', [...ACTIVE_STATUSES])
    .execute();
  return {
    work,
    episodes,
    references: await countReferences(db, id),
    budget: await readBudget(db, id),
    active: activityOf(active),
  };
}

async function countReferences(db: Kysely<Database>, workId: string) {
  const characters = await db
    .selectFrom('characters')
    .select('id')
    .where('work_id', '=', workId)
    .where('disabled_at', 'is', null)
    .execute();
  const looks = await readReferences(db, 'look', { workId });
  const locations = await readReferences(db, 'location', { workId });
  const without = characters.filter(({ id }) => !looks.some((look) => look.character?.id === id));
  const used = [...looks, ...locations].filter(
    (item) => !item.disabledAt && !item.character?.disabledAt,
  );
  return {
    approved: used.filter((item) => item.status === 'approved').length,
    total: used.length + without.length,
  };
}
