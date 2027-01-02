import { hash } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  DEFAULT_FINAL_SETTINGS,
  type ExportPlan,
  exportContent,
  type FinalCut,
  type FinalSettings,
  type FinalView,
  type Music,
  phrasesOf,
  planFinal,
  type SongTiming,
  type TimedMusic,
  toExportPlan,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { readConsistently } from './consistent-read.ts';
import { ApiError } from './errors.ts';
import { readTimelineIn } from './timeline.ts';

/** 以后加了新的设置时，以前存下的没有它，补上默认的。 */
const completeSettings = (saved: Partial<FinalSettings>): FinalSettings => ({
  ...DEFAULT_FINAL_SETTINGS,
  ...saved,
});

/** 还没有改过的一集，版本是 1，编号用集自己的，不会和哪次保存一样。 */
export async function readFinalCut(db: Kysely<Database>, episodeId: string): Promise<FinalCut> {
  const row = await db
    .selectFrom('episodes')
    .leftJoin('final_cuts as cut', 'cut.episode_id', 'episodes.id')
    .select(['episodes.id', 'cut.settings', 'cut.version', 'cut.save_id'])
    .where('episodes.id', '=', episodeId)
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这一集');
  return {
    ...completeSettings(row.settings ?? {}),
    episodeId: row.id,
    version: row.version ?? 1,
    saveId: row.save_id ?? row.id,
  };
}

export async function readMusics(db: Kysely<Database>, workId: string): Promise<Music[]> {
  const rows = await db
    .selectFrom('musics')
    .innerJoin('media_files as media', 'media.id', 'musics.media_id')
    .select(['musics.id', 'musics.name', 'musics.media_id', 'media.duration_ms'])
    .where('musics.work_id', '=', workId)
    .orderBy('musics.created_at', 'desc')
    .orderBy('musics.id')
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    mediaId: row.media_id,
    durationMs: row.duration_ms ?? 0,
  }));
}

/** 对过歌词的，带上每一小段几时唱。 */
async function withPhrases(
  db: Kysely<Database>,
  workId: string,
  musics: readonly Music[],
): Promise<TimedMusic[]> {
  const rows = await db
    .selectFrom('musics')
    .innerJoin('song_details as own', 'own.media_id', 'musics.media_id')
    .select(['musics.id', sql<SongTiming['lines'] | null>`own.timing -> 'lines'`.as('lines')])
    .where('musics.work_id', '=', workId)
    .execute();
  const linesOf = new Map(rows.map(({ id, lines }) => [id, lines]));
  return musics.map((music) => {
    const lines = linesOf.get(music.id);
    return { ...music, phrases: lines ? phrasesOf({ lines }) : null };
  });
}

/** 照现在保存好的设置，要导出的是什么。 */
export const exportPlanOf = ({
  cut,
  timeline,
  musics,
}: Pick<FinalView, 'cut' | 'timeline' | 'musics'>): ExportPlan =>
  toExportPlan(planFinal(timeline, cut, musics));

export const fingerprintOf = (plan: ExportPlan): string => hash('md5', exportContent(plan));

/** 成片页要的全部内容。 */
export const readFinalView = (
  db: Kysely<Database>,
  runtime: ModelRuntime,
  episodeId: string,
): Promise<FinalView> =>
  readConsistently(db, async (snapshot) => {
    const cut = await readFinalCut(snapshot, episodeId);
    const timeline = await readTimelineIn(snapshot, runtime, episodeId);
    const { workId } = timeline;
    const musics = await withPhrases(snapshot, workId, await readMusics(snapshot, workId));
    const view = { cut, timeline, musics };
    return { ...view, fingerprint: fingerprintOf(exportPlanOf(view)) };
  });
