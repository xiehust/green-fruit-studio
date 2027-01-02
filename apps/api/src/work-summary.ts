import type { Database } from '@green-fruit/db';
import { isPartialSplit, readBudget } from '@green-fruit/jobs';
import {
  ACTIVE_STATUSES,
  activityOf,
  type ScriptStep,
  type WorkSummary,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { isNotShelved, readArchivedStates } from './archive.ts';
import { readMissingVoices } from './character-voices.ts';
import { readReferences } from './references.ts';
import { findWork } from './routes/settings.ts';

/** 顶栏在每个页面都要显示，所以单独读一份，不用读完整的任务和设定。 */
export async function readWorkSummary(
  db: Kysely<Database>,
  id: string,
  options: { withoutOpenings?: boolean } = {},
): Promise<WorkSummary> {
  const work = await findWork(db, id);
  const episodes = await db
    .selectFrom('episodes')
    .select(['id', 'title'])
    .where('work_id', '=', id)
    .orderBy('position')
    .execute();
  const active = await db
    .selectFrom('jobs')
    .select(['status', 'video_mode as mode', 'provider_status as providerStatus', 'stall'])
    .distinct()
    .where('work_id', '=', id)
    .where('status', 'in', [...ACTIVE_STATUSES])
    .where(isNotShelved)
    .execute();
  const voices = (await readMissingVoices(db, id, options)).get(id);
  return {
    work,
    ...(work.kind === 'mv' ? { song: await readSongState(db, id) } : {}),
    archived: (await readArchivedStates(db, [id])).get(id) ?? null,
    episodes,
    references: await countReferences(db, id),
    voices: { missing: voices?.names.length ?? 0, shots: voices?.shots ?? 0 },
    scripts: await readScriptSteps(db, id),
    budget: await readBudget(db, id),
    active: activityOf(active),
  };
}

/** MV 选了哪首歌，对过歌词没有。 */
export async function readSongState(
  db: Kysely<Database>,
  workId: string,
): Promise<NonNullable<WorkSummary['song']> | null> {
  const row = await db
    .selectFrom('final_cuts as cut')
    .innerJoin('musics', 'musics.id', 'cut.music_id')
    .leftJoin('song_details as own', 'own.media_id', 'musics.media_id')
    .select(['musics.name', sql<boolean>`own.timing is not null`.as('is_timed')])
    .where('cut.work_id', '=', workId)
    .executeTakeFirst();
  return row ? { name: row.name, isTimed: row.is_timed } : null;
}

/** 剧本里的每一集做到哪里了。确认过的优先，其次是正在拆的、已经拆好的，最后才是失败的。 */
async function readScriptSteps(db: Kysely<Database>, workId: string): Promise<ScriptStep[]> {
  const rows = await db
    .selectFrom('script_episodes as episode')
    .innerJoin('scripts', 'scripts.id', 'episode.script_id')
    .select((eb) => [
      'episode.id',
      'episode.position',
      'episode.title',
      eb
        .selectFrom('breakdowns')
        .select('episode_id')
        .whereRef('script_episode_id', '=', 'episode.id')
        .where('episode_id', 'is not', null)
        .orderBy('confirmed_at', 'desc')
        .limit(1)
        .as('episode_id'),
      eb
        .selectFrom('episodes')
        .select('episodes.id')
        .whereRef('episodes.script_episode_id', '=', 'episode.id')
        .limit(1)
        .as('used_by'),
      eb
        .exists(
          eb.selectFrom('breakdowns').select('id').whereRef('script_episode_id', '=', 'episode.id'),
        )
        .as('has_draft'),
      eb
        .selectFrom('jobs')
        .select('status')
        .whereRef('script_episode_id', '=', 'episode.id')
        .where(isPartialSplit, '=', false)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(1)
        .as('job_status'),
    ])
    .where('episode.work_id', '=', workId)
    .orderBy('scripts.created_at', 'desc')
    .orderBy('scripts.id', 'desc')
    .orderBy('episode.position')
    .execute();
  return rows.map(({ id, position, title, episode_id, used_by, has_draft, job_status }) => ({
    id,
    order: position,
    title,
    episodeId: used_by ?? episode_id,
    isCurrent: used_by !== null,
    state:
      (used_by ?? episode_id)
        ? 'confirmed'
        : job_status && ACTIVE_STATUSES.includes(job_status)
          ? 'splitting'
          : has_draft
            ? 'draft'
            : job_status === 'failed'
              ? 'failed'
              : 'new',
  }));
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
