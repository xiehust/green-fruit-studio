import type { Database } from '@green-fruit/db';
import type { Kysely } from 'kysely';
import { anyOf } from './any-of.ts';

/*
 * 以前出的空景和开场图，见 ADR 0034。现在不再出新的，出过的、选好的都留着（ADR 0037）。
 */

/** 这几场、这几个镜头上有几张空景和开场图、选过几次。删掉之前、改回去之前要看。没有时是 null。 */
export async function countPictures(
  db: Kysely<Database>,
  { sceneIds, shotIds }: { sceneIds: readonly string[]; shotIds: readonly string[] },
): Promise<{ made: number; chosen: number } | null> {
  const made = await db
    .selectFrom('jobs')
    .select('id')
    // 没有画成的不算。不收钱，也没有东西要留。
    .where('status', 'not in', ['failed', 'cancelled'])
    .where((eb) =>
      eb.or([
        eb('scene_id', '=', anyOf([...sceneIds])),
        eb('opening_shot_id', '=', anyOf([...shotIds])),
      ]),
    )
    .execute();
  const chosen = await db
    .selectFrom('picture_choices')
    .select('id')
    .where((eb) =>
      eb.or([eb('scene_id', '=', anyOf([...sceneIds])), eb('shot_id', '=', anyOf([...shotIds]))]),
    )
    .execute();
  return made.length + chosen.length > 0 ? { made: made.length, chosen: chosen.length } : null;
}
