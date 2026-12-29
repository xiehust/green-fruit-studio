import { createHash } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import type { Breakdown } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { violatesForeignKey } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import type { Call } from './call.ts';

/** 能把修改改回去的几张表，也是接口地址里的那一段。 */
export type Editable = 'works' | 'characters' | 'looks' | 'locations';
/** 能把新建删掉的。 */
export type Creatable = Editable | 'episodes';

const LABELS: Record<Creatable, string> = {
  works: '作品',
  characters: '角色',
  looks: '造型',
  locations: '地点',
  episodes: '这一集',
};

/**
 * 怎样改回去。存在记录里，所以只能加新的种类，已经有的不能改意思。
 *
 * - edit：把这几个字段换回原来的，现在的内容必须还是 agent 写完的那一次保存（saveId）。换回去之后，保存编号也用原
 *   来的 beforeSaveId，因为内容就是那一次的，所以前面的几步还能接着改回去。
 * - create：删掉新建的，必须和刚建好时一模一样，也没有别处用到。
 * - create_if_untouched：同上，但已经改过、用过的就留着，不算没做成。
 * - revert：拆分稿退回到之前的那一版。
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
  | { kind: 'revert'; breakdownId: string; version: number; to: number };

/** 工具写下的办法。新建的东西是什么样，由程序在这一步做完时记下。 */
export type UndoDraft =
  Exclude<UndoStep, { seen: string }> | Omit<Extract<UndoStep, { seen: string }>, 'seen'>;

export const completeUndo = (
  db: Kysely<Database>,
  steps: readonly UndoDraft[],
): Promise<UndoStep[]> =>
  Promise.all(
    steps.map(async (step): Promise<UndoStep> => {
      if (step.kind === 'edit' || step.kind === 'revert') return step;
      return { ...step, seen: (await describeState(db, step.what, step.id)) ?? '' };
    }),
  );

/** 之后又被改过、用过，不能硬改回去。 */
const moved = (what: Creatable, reason: string) =>
  new ApiError(409, 'version_conflict', `${LABELS[what]}${reason}，没有改回去`);

/** 倒着一步步改回去。在一个事务里调用，有一步不行就全部不改。返回留下没有删的。 */
export async function applyUndo(
  { db, call }: { db: Kysely<Database>; call: Call },
  steps: readonly UndoStep[],
): Promise<string[]> {
  const kept: string[] = [];
  for (const step of [...steps].reverse()) {
    switch (step.kind) {
      case 'edit':
        await undoEdit(call, step);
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

async function undoEdit(call: Call, step: Extract<UndoStep, { kind: 'edit' }>): Promise<void> {
  const url = `/api/${step.what}/${step.id}`;
  try {
    const now = await call<{ version: number; saveId: string }>('GET', url);
    if (now.saveId !== step.saveId) throw moved(step.what, '之后又改过了');
    await call('PATCH', url, { version: now.version, saveId: step.beforeSaveId, ...step.before });
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'not_found') throw error;
    throw moved(step.what, '已经删除了');
  }
}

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
    if (what === 'episodes') {
      const scenes = db.selectFrom('scenes').select('id').where('episode_id', '=', id);
      const shots = await db
        .selectFrom('shots')
        .select('id')
        .where('scene_id', 'in', scenes)
        .execute();
      for (const shot of shots) await call('DELETE', `/api/shots/${shot.id}`);
      for (const scene of await scenes.execute()) await call('DELETE', `/api/scenes/${scene.id}`);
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
  const row = await db.selectFrom(what).select('name').where('id', '=', id).executeTakeFirst();
  return row?.name ?? '';
}
