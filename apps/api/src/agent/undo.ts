import { createHash } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import type { Breakdown, ImagePurpose } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { violatesForeignKey } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import { OWNER_COLUMNS } from '../references.ts';
import { lockReference, placeImage } from '../routes/references.ts';
import type { Call } from './call.ts';

/** 能把修改改回去的几张表，也是接口地址里的那一段。 */
export type Editable =
  'works' | 'characters' | 'looks' | 'locations' | 'episodes' | 'scenes' | 'shots' | 'segments';
/** 能把新建删掉的。 */
export type Creatable = Exclude<Editable, 'segments'>;

const LABELS: Record<Editable, string> = {
  works: '作品',
  characters: '角色',
  looks: '造型',
  locations: '地点',
  episodes: '这一集',
  scenes: '这一场',
  shots: '镜头',
  segments: '开场站位',
};

/**
 * 怎样改回去。存在记录里，所以只能加新的种类，已经有的不能改意思。
 *
 * - edit：把这几个字段换回原来的，现在的内容必须还是 agent 写完的那一次保存（saveId）。换回去之后，保存编号也用原
 *   来的 beforeSaveId，因为内容就是那一次的，所以前面的几步还能接着改回去。
 * - create：删掉新建的，必须和刚建好时一模一样，也没有别处用到。
 * - create_if_untouched：同上，但已经改过、用过的就留着，不算没做成。
 * - revert：拆分稿退回到之前的那一版。
 * - move：移回原来的地方，现在必须还在 agent 放的那里。after 和 back 都是排在它前面的那一个，最前面的为 null。
 * - regroup：照原来的分法重新分，groups 是每段的镜头。
 * - select：换回原来选用的，现在必须还选用着 agent 选的那个。
 * - place：图位里换回原来的图，before 为 null 就是拿掉。
 * - withdraw：撤回定稿，用它生成过的不行。
 */
export type UndoStep =
  | {
      kind: 'edit';
      what: Editable;
      id: string;
      saveId: string;
      before: Record<string, unknown>;
      beforeSaveId: string;
    }
  | { kind: 'create' | 'create_if_untouched'; what: Creatable; id: string; seen: string }
  | { kind: 'revert'; breakdownId: string; version: number; to: number }
  | {
      kind: 'move';
      what: 'scenes' | 'shots';
      id: string;
      after: string | null;
      back: string | null;
    }
  | { kind: 'regroup'; segments: string[]; groups: string[][] }
  | {
      kind: 'select';
      what: 'segments' | 'lines';
      id: string;
      jobId: string | null;
      before: string | null;
    }
  | {
      kind: 'place';
      what: 'look' | 'location';
      id: string;
      purpose: ImagePurpose;
      mediaId: string;
      before: string | null;
    }
  | { kind: 'withdraw'; what: 'look' | 'location'; id: string; approvedId: string };

/** 工具写下的办法。新建的东西是什么样，由程序在这一步做完时记下。 */
export type UndoDraft =
  Exclude<UndoStep, { seen: string }> | Omit<Extract<UndoStep, { seen: string }>, 'seen'>;

const isCreate = (
  step: UndoDraft,
): step is Extract<UndoDraft, { kind: 'create' | 'create_if_untouched' }> =>
  step.kind === 'create' || step.kind === 'create_if_untouched';

export const completeUndo = (
  db: Kysely<Database>,
  steps: readonly UndoDraft[],
): Promise<UndoStep[]> =>
  Promise.all(
    steps.map(async (step): Promise<UndoStep> => {
      if (!isCreate(step)) return step;
      return { ...step, seen: (await describeState(db, step.what, step.id)) ?? '' };
    }),
  );

/** 之后又被改过、用过，不能硬改回去。 */
const moved = (what: Editable, reason: string) =>
  new ApiError(409, 'version_conflict', `${LABELS[what]}${reason}，没有改回去`);

/** 倒着一步步改回去。在一个事务里调用，有一步不行就全部不改。返回留下没有删的。 */
export async function applyUndo(
  { db, call, userId }: { db: Kysely<Database>; call: Call; userId: string },
  steps: readonly UndoStep[],
): Promise<string[]> {
  const kept: string[] = [];
  for (const step of [...steps].reverse()) {
    switch (step.kind) {
      case 'edit':
        await undoEdit(db, call, step);
        break;
      case 'revert': {
        const { breakdownId, to } = step;
        const { version } = await call<Breakdown>('GET', `/api/breakdowns/${breakdownId}`);
        if (!(await isSameContent(db, breakdownId, version, step.version))) {
          const message = '拆分稿之后又改过了，没有改回去。可以在剧本页的历史里退回到任何一版';
          throw new ApiError(409, 'version_conflict', message);
        }
        const saveId = crypto.randomUUID();
        await call('POST', `/api/breakdowns/${breakdownId}/revert`, { version, saveId, to });
        break;
      }
      case 'move':
        await undoMove(db, call, step);
        break;
      case 'regroup':
        await call('POST', '/api/segments/regroup', {
          segments: step.segments,
          groups: step.groups,
        }).catch((error) => {
          if (!(error instanceof ApiError)) throw error;
          throw new ApiError(409, 'version_conflict', `没有改回去：${error.message}`);
        });
        break;
      case 'select':
        await call('POST', `/api/${step.what}/${step.id}/selection`, {
          jobId: step.before,
          replaces: step.jobId,
        }).catch((error) => {
          if (!(error instanceof ApiError)) throw error;
          throw new ApiError(409, 'version_conflict', `没有改回去：${error.message}`);
        });
        break;
      case 'place':
        await undoPlace(db, step);
        break;
      case 'withdraw':
        await withdraw(db, step, userId);
        break;
      default: {
        const { kind, what, id, seen } = step;
        const now = await describeState(db, what, id);
        // 已经由主人删掉了，正是要的结果。
        if (now === null) break;
        if (now === seen && (await remove({ db, call }, what, id))) break;
        if (kind === 'create') throw moved(what, '建好之后又改过，或者已经用上了');
        kept.push(`${LABELS[what]}“${await nameOf(db, what, id)}”`);
      }
    }
  }
  return kept;
}

async function undoEdit(
  db: Kysely<Database>,
  call: Call,
  { what, id, saveId, before, beforeSaveId }: Step<'edit'>,
): Promise<void> {
  const now = await db
    .selectFrom(what)
    .select(['version', 'save_id'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!now) throw moved(what, '已经删除了');
  if (now.save_id !== saveId) throw moved(what, '之后又改过了');
  await call('PATCH', `/api/${what}/${id}`, {
    version: now.version,
    saveId: beforeSaveId,
    ...before,
  });
}

/** 排在它前面的是哪一个。最前面的为 null，已经不在了的为 undefined。 */
export async function readPrevious(
  db: Kysely<Database>,
  what: 'scenes' | 'shots',
  id: string,
): Promise<string | null | undefined> {
  const parent = sql.ref(what === 'scenes' ? 'episode_id' : 'scene_id');
  const { rows } = await sql<{ previous: string | null }>`
    select (
      select other.id from ${sql.table(what)} as other
        where other.${parent} = item.${parent} and other.position < item.position
        order by other.position desc limit 1
    ) as previous from ${sql.table(what)} as item where item.id = ${id}`.execute(db);
  return rows[0]?.previous;
}

async function undoMove(
  db: Kysely<Database>,
  call: Call,
  { what, id, after, back }: Step<'move'>,
): Promise<void> {
  const now = await readPrevious(db, what, id);
  if (now === undefined) throw moved(what, '已经删除了');
  if (now !== after) throw moved(what, '之后又移动过，或者前后加了别的');
  await call('POST', `/api/${what}/${id}/move`, { after: back }).catch((error) => {
    if (!(error instanceof ApiError)) throw error;
    throw moved(what, '原来的位置已经变了');
  });
}

/** 换下来的图还在，可能是自己上传的，不是候选，所以不走“放进图位”的接口。 */
async function undoPlace(
  db: Kysely<Database>,
  { what, id, purpose, mediaId, before }: Step<'place'>,
): Promise<void> {
  const removed = await db.transaction().execute(async (trx) => {
    await lockReference(trx, what, id);
    const { numDeletedRows } = await trx
      .deleteFrom('reference_images')
      .where('media_id', '=', mediaId)
      .where(OWNER_COLUMNS[what], '=', id)
      .where('purpose', '=', purpose)
      .executeTakeFirst();
    if (numDeletedRows > 0n && before) {
      await placeImage(trx, what, id, { mediaId: before, purpose });
    }
    return numDeletedRows > 0n;
  });
  if (!removed) throw moved(what === 'look' ? 'looks' : 'locations', '的图之后又换过了');
}

/** 已经照它出过图、生成过视频的不能撤回：那些结果记着用的是哪一版。 */
async function withdraw(
  db: Kysely<Database>,
  { what, id, approvedId }: Step<'withdraw'>,
  userId: string,
): Promise<void> {
  const table = what === 'look' ? 'looks' : 'locations';
  const now = await db
    .selectFrom('standing_approvals')
    .select(['id', 'work_id'])
    .where(OWNER_COLUMNS[what], '=', id)
    .orderBy('number', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (now?.id !== approvedId) throw moved(table, '之后又定过稿');
  const used = await db
    .selectFrom('jobs')
    .select('id')
    .where('work_id', '=', now.work_id)
    .where(sql<boolean>`position(${approvedId} in input::text) > 0`)
    .limit(1)
    .executeTakeFirst();
  if (used) throw moved(table, '已经用这一版定稿生成过，不能撤回。可以改好之后再定一版');
  await db
    .insertInto('withdrawn_approvals')
    .values({ approved_id: approvedId, work_id: now.work_id, withdrawn_by: userId })
    .execute();
}
type Step<Kind extends UndoStep['kind']> = Extract<UndoStep, { kind: Kind }>;

/** 改了又退回来的，版本不同，内容一样。 */
async function isSameContent(
  db: Kysely<Database>,
  breakdownId: string,
  now: number,
  then: number,
): Promise<boolean> {
  if (now === then) return true;
  const { rows } = await sql<{ same: boolean }>`
    select count(distinct content) = 1 as same from breakdown_versions
      where breakdown_id = ${breakdownId} and version in (${now}, ${then})`.execute(db);
  return rows[0]?.same === true;
}

/** 和别的镜头合成一段了，删掉它会改变那一段。 */
async function isMerged(db: Kysely<Database>, shotId: string): Promise<boolean> {
  const { count } = await db
    .selectFrom('shots')
    .select((eb) => eb.fn.countAll<number>().as('count'))
    .where('segment_id', '=', (eb) =>
      eb.selectFrom('shots as own').select('own.segment_id').where('own.id', '=', shotId),
    )
    .executeTakeFirstOrThrow();
  return Number(count) > 1;
}

/** 别处用到了就不删，返回 false。 */
async function remove(
  { db, call }: { db: Kysely<Database>; call: Call },
  what: Creatable,
  id: string,
): Promise<boolean> {
  try {
    if (what === 'works') {
      // 网页上没有删除作品，只有刚建好、里面什么都没有的才能这样删。
      await db.deleteFrom('works').where('id', '=', id).execute();
      return true;
    }
    if (what === 'shots' && (await isMerged(db, id))) return false;
    if (what === 'episodes' || what === 'scenes') {
      const scenes = db
        .selectFrom('scenes')
        .select('id')
        .where(what === 'episodes' ? 'episode_id' : 'id', '=', id);
      const shots = await db
        .selectFrom('shots')
        .select('id')
        .where('scene_id', 'in', scenes)
        .execute();
      for (const shot of shots) {
        if (what === 'scenes' && (await isMerged(db, shot.id))) return false;
        await call('DELETE', `/api/shots/${shot.id}`);
      }
      if (what === 'episodes') {
        for (const scene of await scenes.execute()) {
          await call('DELETE', `/api/scenes/${scene.id}`);
        }
      }
    }
    await call('DELETE', `/api/${what}/${id}`);
    return true;
  } catch (error) {
    if (violatesForeignKey(error)) return false;
    if (error instanceof ApiError && ['in_use', 'has_approved', 'not_empty'].includes(error.code)) {
      return false;
    }
    throw error;
  }
}

/**
 * 刚建好的东西现在是什么样，变成一段短的文字。改过文字、换过图、出过图、定过稿、停用过，都会不一样。已经不在时
 * 为 null。
 */
export async function describeState(
  db: Kysely<Database>,
  what: Creatable,
  id: string,
): Promise<string | null> {
  const state = await readState(db, what, id);
  return state
    ? createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 32)
    : null;
}

async function readState(db: Kysely<Database>, what: Creatable, id: string) {
  switch (what) {
    case 'works':
      return db.selectFrom('works').select('save_id').where('id', '=', id).executeTakeFirst();
    case 'characters': {
      const row = await db
        .selectFrom('characters')
        .select(['save_id', 'disabled_at'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row) return null;
      const looks = await db
        .selectFrom('looks')
        .select('id')
        .where('character_id', '=', id)
        .orderBy('id')
        .execute();
      const states: unknown[] = [];
      for (const look of looks) states.push([look.id, await readState(db, 'looks', look.id)]);
      return { ...row, looks: states };
    }
    case 'looks':
    case 'locations': {
      const owner = what === 'looks' ? 'look_id' : 'location_id';
      const row = await db
        .selectFrom(what)
        .select(['save_id', 'disabled_at'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row) return null;
      const images = await db
        .selectFrom('reference_images')
        .select('media_id')
        .where(owner, '=', id)
        .orderBy('media_id')
        .execute();
      const jobs = await db.selectFrom('jobs').select('id').where(owner, '=', id).execute();
      return { ...row, images, jobs: jobs.length };
    }
    case 'shots': {
      const row = await db
        .selectFrom('shots')
        .select('save_id')
        .where('shots.id', '=', id)
        .executeTakeFirst();
      if (!row) return null;
      const jobs = await db.selectFrom('jobs').select('id').where('shot_id', '=', id).execute();
      return { ...row, jobs: jobs.length };
    }
    case 'scenes': {
      const row = await db
        .selectFrom('scenes')
        .select('save_id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row) return null;
      const shots = await db
        .selectFrom('shots')
        .select('id')
        .where('scene_id', '=', id)
        .orderBy('id')
        .execute();
      const states: unknown[] = [];
      for (const shot of shots) states.push([shot.id, await readState(db, 'shots', shot.id)]);
      return { ...row, shots: states };
    }
    case 'episodes': {
      const row = await db
        .selectFrom('episodes')
        .select(['save_id', 'script_episode_id'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row) return null;
      const scenes = await db
        .selectFrom('scenes')
        .select(['id', 'save_id'])
        .where('episode_id', '=', id)
        .orderBy('position')
        .execute();
      const segments = await db
        .selectFrom('segments')
        .innerJoin('scenes', 'scenes.id', 'segments.scene_id')
        .select(['segments.id', 'segments.save_id', 'segments.video_model'])
        .where('scenes.episode_id', '=', id)
        .orderBy('segments.id')
        .execute();
      const shots = await db
        .selectFrom('shots')
        .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
        .select(['shots.id', 'shots.save_id', 'shots.segment_id'])
        .where('scenes.episode_id', '=', id)
        .orderBy('scenes.position')
        .orderBy('shots.position')
        .execute();
      // 有过生成记录的不能删，哪怕没有成功：那是主人已经在做的一集。
      const jobs = await db
        .selectFrom('jobs')
        .innerJoin('shots', 'shots.id', 'jobs.shot_id')
        .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
        .select('jobs.id')
        .where('scenes.episode_id', '=', id)
        .execute();
      return { ...row, scenes, segments, shots, jobs: jobs.length };
    }
  }
}

async function nameOf(db: Kysely<Database>, what: Creatable, id: string): Promise<string> {
  if (what === 'episodes') {
    const row = await db
      .selectFrom('episodes')
      .select('title')
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.title ?? '';
  }
  if (what === 'scenes' || what === 'shots') return '';
  const row = await db.selectFrom(what).select('name').where('id', '=', id).executeTakeFirst();
  return row?.name ?? '';
}
