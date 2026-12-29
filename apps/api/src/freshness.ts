import { createHash } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import { changesSince, type DetectedChange, toContentChange } from '@green-fruit/models';
import type { Decision, Freshness, Selection } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { anyOf } from './any-of.ts';

/** 对内容取指纹。内容相同，指纹就相同。 */
export const fingerprintOf = (content: unknown) =>
  createHash('sha256').update(JSON.stringify(content)).digest('hex');

const fingerprintOfChanges = (changes: DetectedChange[]) =>
  fingerprintOf(
    changes.map(({ key, value }) => [key, value]).sort(([a = ''], [b = '']) => (a < b ? -1 : 1)),
  );

/** 绝大多数候选没有改动，不用每次都算。 */
const NO_CHANGES = fingerprintOfChanges([]);

type Acceptance = Decision & { changes: DetectedChange[] };

/** 每个候选确认过“没影响，继续用”的记录。 */
export async function readAcceptances(
  db: Kysely<Database>,
  jobIds: string[],
): Promise<Map<string, Acceptance[]>> {
  if (jobIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('accepted_changes as accepted')
    .innerJoin('users', 'users.id', 'accepted.accepted_by')
    .select(['accepted.job_id', 'accepted.changes', 'accepted.created_at', 'users.username'])
    .where('accepted.job_id', '=', anyOf(jobIds))
    .orderBy('accepted.created_at')
    .execute();
  const byJob = Map.groupBy(rows, (row) => row.job_id);
  return new Map(
    [...byJob].map(([jobId, accepted]) => [
      jobId,
      accepted.map((row) => ({
        changes: row.changes as DetectedChange[],
        by: row.username,
        at: row.created_at.toISOString(),
      })),
    ]),
  );
}

/**
 * 有没有过期。确认只对当时看到的那些改动有效：指纹由每处改动改成了什么算出，
 * 之后再改别的，指纹不同，又会提示；改回确认时的样子，确认仍然有效。
 *
 * settle 去掉确认时记下的、现在不用再比较的改动。
 */
export function toFreshness(
  detected: DetectedChange[],
  acceptances: Acceptance[] = [],
  settle = (changes: DetectedChange[]) => changes,
): Freshness {
  if (detected.length === 0) {
    return {
      changes: [],
      changesFingerprint: NO_CHANGES,
      accepted: null,
      since: null,
      expired: false,
    };
  }
  const changesFingerprint = fingerprintOfChanges(detected);
  const accepted = acceptances.find(
    ({ changes }) => fingerprintOfChanges(settle(changes)) === changesFingerprint,
  );
  const last = acceptances.at(-1);
  const expired = !accepted;
  return {
    changes: detected.filter(({ within }) => within === undefined).map(toContentChange),
    changesFingerprint,
    accepted: accepted ? { by: accepted.by, at: accepted.at } : null,
    since:
      expired && last
        ? { by: last.by, at: last.at, changes: changesSince(settle(last.changes), detected) }
        : null,
    expired,
  };
}

/** 每个生成段或每句台词现在的选用。没有选用过的不返回，选用过又取消的是 null。 */
export async function readSelections(
  db: Kysely<Database>,
  column: 'segment_id' | 'line_id',
  ids: string[],
): Promise<Map<string, Selection | null>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .selectFrom('selections as selection')
    .innerJoin('users', 'users.id', 'selection.selected_by')
    .select([
      `selection.${column} as owner_id`,
      'selection.job_id',
      'selection.created_at',
      'users.username',
    ])
    .distinctOn(`selection.${column}`)
    .where(`selection.${column}`, '=', anyOf(ids))
    .orderBy(`selection.${column}`)
    .orderBy('selection.created_at', 'desc')
    .orderBy('selection.id', 'desc')
    .execute();
  return new Map(
    rows.flatMap(({ owner_id, job_id, created_at, username }) =>
      owner_id
        ? [
            [
              owner_id,
              job_id ? { jobId: job_id, by: username, at: created_at.toISOString() } : null,
            ] as const,
          ]
        : [],
    ),
  );
}
