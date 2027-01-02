import type { Database } from '@green-fruit/db';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';

/**
 * 这几个镜头所在的集里，写着是唱的台词，见 ADR 0038。只有成片的音乐是歌的时候才算。这里按 isSong 的写法查，不把整份设置
 * 都读进来算。
 */
export async function readSung(
  db: Kysely<Database>,
  shotIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (shotIds.length === 0) return new Set();
  const rows = await db
    .selectFrom('final_cuts')
    .select(sql<{ lineId: string }[] | null>`settings->'lyrics'`.as('lyrics'))
    .where('episode_id', 'in', (eb) =>
      eb
        .selectFrom('shots')
        .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
        .select('scenes.episode_id')
        .where('shots.id', '=', anyOf(shotIds)),
    )
    .where(sql<boolean>`settings->'music'->>'role' = 'song'`)
    .execute();
  return new Set(rows.flatMap(({ lyrics }) => (lyrics ?? []).map(({ lineId }) => lineId)));
}
