import type { Database } from '@green-fruit/db';
import { standingSourceOf } from '@green-fruit/models';
import type { SegmentStanding } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { readConsistently } from './consistent-read.ts';
import { ApiError } from './errors.ts';
import { readSegments, snapshotToFilm } from './segments.ts';

/** 一场里各段的站位，现在拍的话靠什么告诉模型。舞台页照它写，所以只看真的会发什么。 */
export const readStandings = (db: Kysely<Database>, sceneId: string): Promise<SegmentStanding[]> =>
  readConsistently(db, async (snapshot) => {
    const scene = await snapshot
      .selectFrom('scenes')
      .select('id')
      .where('id', '=', sceneId)
      .executeTakeFirst();
    if (!scene) throw new ApiError(404, 'not_found', '没有这一场');
    const rows = await snapshot
      .selectFrom('shots')
      .select('segment_id')
      .where('scene_id', '=', sceneId)
      .orderBy('position')
      .execute();
    const ids = [...new Set(rows.map(({ segment_id }) => segment_id))];
    const contents = await readSegments(snapshot, ids);
    return ids.flatMap((id): SegmentStanding[] => {
      const content = contents.get(id);
      if (!content) return [];
      return [
        {
          shotIds: content.shots.map((shot) => shot.id),
          source: standingSourceOf(content.videoModel, snapshotToFilm(content)),
          blocking: content.snapshot.blocking,
          opening: content.opening?.isUsed ? content.opening.number : null,
        },
      ];
    });
  });
