import { createHash } from 'node:crypto';
import type { Database } from '@green-fruit/db';
import type {
  Breakdown,
  Character,
  ImagePurpose,
  PlateSide,
  ShotJobs,
  SongCut,
  SongCutSaved,
} from '@green-fruit/shared';
import { removedFrom } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { violatesForeignKey } from '../database-errors.ts';
import { ApiError } from '../errors.ts';
import { readPickedSheet } from '../image-generation.ts';
import { countPictures } from '../old-pictures.ts';
import { OWNER_COLUMNS } from '../references.ts';
import { previewRegroup } from '../regroup.ts';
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
 * - aliases：去掉加进这个角色的几个别名。别的都不动，所以之后又写过外貌也能去掉。
 * - revert：拆分稿退回到之前的那一版。
 * - move：移回原来的地方，现在必须还在 agent 放的那里。after 和 back 都是排在它前面的那一个，最前面的为 null。
 * - regroup：照原来的分法重新分，groups 是每段的镜头。现在的几段必须和 agent 刚分好时一样。
 * - select：换回原来选用的，现在必须还选用着 agent 选的那个。
 * - place：图位里换回原来的图，before 为 null 就是拿掉。
 * - final：成片的几项设置换回原来的，现在必须还是 agent 写完的那一次保存。和 edit 一样，保存编号也用原来的。
 * - cut：MV 的镜头换回原来切的那一版，现在必须还是 agent 写完的那一次。歌换过的也换回去。created 是它新加的镜头，主人之后动过
 *   就不改。
 * - previz：白模换回之前的一版，before 为 null 就是去掉。现在必须还是 agent 存的那一版。
 * - pick：空景和开场图选的是哪一张。现在不再有新的，以前记下的照样能改回去。
 * - stage：以前摆的舞台。舞台去掉了（ADR 0037），存着的不再用，所以没有什么要换；它顺带写的开场站位另外用 edit 改回去。
 * - withdraw：撤回定稿，用它生成过的不行。
 * - archive：归档换回原来的样子，archived 是原来归档了没有。之后已经是那样了，就不用再做。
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
  | {
      kind: 'aliases';
      characterId: string;
      names: string[];
      /** 加别名的那次保存和它前面的一次。 */
      saveId?: string;
      beforeSaveId?: string;
    }
  | { kind: 'revert'; breakdownId: string; version: number; to: number }
  | {
      kind: 'move';
      what: 'scenes' | 'shots';
      id: string;
      after: string | null;
      back: string | null;
    }
  | { kind: 'regroup'; segments: string[]; groups: string[][]; seen: string }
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
  | {
      kind: 'final';
      episodeId: string;
      saveId: string;
      before: Record<string, unknown>;
      beforeSaveId: string;
    }
  | {
      kind: 'cut';
      episodeId: string;
      saveId: string;
      before: SongCutSaved['before'];
      beforeSaveId: string;
      created: string[];
      seen: string;
    }
  | { kind: 'previz'; segmentId: string; previzId: string | null; before: string | null }
  | {
      kind: 'stage';
      sceneId: string;
      saveId: string;
      /** 存着的整份，见 StoredStage。 */
      before: object;
      beforeSaveId: string;
    }
  | {
      kind: 'pick';
      sceneId: string;
      item: { kind: 'plate'; side: PlateSide } | { kind: 'opening'; shotId: string };
      jobId: string | null;
      before: string | null;
      /** 原来的那一次选择。 */
      choiceId: string | null;
    }
  | { kind: 'withdraw'; what: 'look' | 'location'; id: string; approvedId: string }
  | { kind: 'archive'; workId: string; archived: boolean };

/** 工具写下的办法。新建的东西是什么样，由程序在这一步做完时记下。 */
export type UndoDraft = Exclude<UndoStep, { seen: string }> | WithoutSeen<UndoStep>;
type WithoutSeen<Step> = Step extends { seen: string } ? Omit<Step, 'seen'> : never;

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
      if (step.kind === 'regroup') {
        return { ...step, seen: digest(await readSegmentStates(db, step.segments)) };
      }
      if (step.kind === 'cut') {
        return { ...step, seen: digest(await readShotStates(db, step.created)) };
      }
      if (!isCreate(step)) return step;
      return { ...step, seen: (await describeState(db, step.what, step.id)) ?? '' };
    }),
  );

/** 之后又被改过、用过，不能硬改回去。 */
const moved = (what: Editable, reason: string) =>
  new ApiError(409, 'version_conflict', `${LABELS[what]}${reason}，没有改回去`);

/** 倒着一步步改回去。在一个事务里调用，有一步不行就全部不改。返回留下没有删的。 */
export async function applyUndo(
  {
    db,
    call,
    userId,
    workId,
    accepted,
  }: {
    db: Kysely<Database>;
    call: Call;
    userId: string;
    workId: string | null;
    /** 主人看过、同意的：改回去之后，哪些镜头会从不花钱变成真的花钱。 */
    accepted: readonly string[];
  },
  steps: readonly UndoStep[],
): Promise<string[]> {
  await lockUndone(db, workId, steps);
  const kept: string[] = [];
  for (const step of [...steps].reverse()) {
    switch (step.kind) {
      case 'edit':
        await undoEdit(db, call, step);
        break;
      case 'aliases':
        await removeAliases(call, step);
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
        // 站位和候选都挂在段上，换了分法就看不到了。
        if (digest(await readSegmentStates(db, step.segments)) !== step.seen) {
          const message =
            '分好之后又写过站位、做过白模、换过模型或者生成过，没有改回去。要换分法，请在分镜页上合成一段或者拆开';
          throw new ApiError(409, 'version_conflict', message);
        }
        await undoRegroup(db, call, step, accepted);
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
      case 'final':
        await undoFinal(db, call, step);
        break;
      case 'cut':
        await undoCut(db, call, step);
        break;
      case 'pick':
        await undoPick(db, step, userId);
        break;
      case 'stage':
        break;
      case 'withdraw':
        await withdraw(db, step, userId);
        break;
      case 'previz':
        await call('POST', `/api/segments/${step.segmentId}/previz/choice`, {
          previzId: step.before,
          replaces: step.previzId,
        }).catch((error) => {
          if (!(error instanceof ApiError)) throw error;
          throw new ApiError(409, 'version_conflict', `没有改回去：${error.message}`);
        });
        break;
      case 'archive':
        await call('POST', `/api/works/${step.archived ? 'archive' : 'restore'}`, {
          workIds: [step.workId],
        });
        break;
      default: {
        const { kind, what, id, seen } = step;
        const now = await describeState(db, what, id);
        // 已经由主人删掉了，正是要的结果。
        if (now === null) break;
        if (now === seen && (await remove({ db, call }, what, id))) break;
        if (kind === 'create') throw moved(what, await whyKept(db, what, id));
        kept.push(`${LABELS[what]}“${await nameOf(db, what, id)}”`);
      }
    }
  }
  return kept;
}

/** 还没有配过的，保存编号用集自己的（readFinalCut）。agent 改了又全部改回去的，也回到它，不算配过。 */
const IS_CUT = sql<boolean>`save_id <> episode_id`;

/** 同样，以前没有摆过的舞台，编号是场自己的。 */
const IS_STAGED = sql<boolean>`stages.save_id <> stages.scene_id`;

/** 新建的为什么不能删。成片页离得远，主人不一定想得到是那里，所以写明。 */
async function whyKept(db: Kysely<Database>, what: Creatable, id: string): Promise<string> {
  if (what === 'episodes') {
    const kept = '改回去会一起删掉';
    const exported = await db
      .selectFrom('exports')
      .select('id')
      .where('episode_id', '=', id)
      .limit(1)
      .execute();
    if (exported.length > 0) return `在成片页导出过，${kept}`;
    const cut = await db
      .selectFrom('final_cuts')
      .select('save_id')
      .where('episode_id', '=', id)
      .where(IS_CUT)
      .execute();
    if (cut.length > 0) return `在成片页配过裁切、字幕或音乐，${kept}`;
  }
  return '建好之后又改过，或者已经用上了';
}

/** 换回原来的分法，也换回那时用的模型，可能从模拟或自己部署的变回花钱的，要主人看过才做。 */
async function undoRegroup(
  db: Kysely<Database>,
  call: Call,
  { segments, groups }: Step<'regroup'>,
  accepted: readonly string[],
): Promise<void> {
  try {
    const { turnsReal } = await previewRegroup(db, { segments, groups });
    if (turnsReal.length > 0 && turnsReal.join() !== accepted.join()) {
      const message = `还没有改回去：${turnsReal.join('；')}`;
      throw new ApiError(409, 'quote_changed', message, { latest: { turnsReal } });
    }
    await call('POST', '/api/segments/regroup', { segments, groups });
  } catch (error) {
    if (!(error instanceof ApiError) || error.code === 'quote_changed') throw error;
    throw new ApiError(409, 'version_conflict', `没有改回去：${error.message}`);
  }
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
  if (what === 'shots' && Array.isArray(before.lines)) {
    const kept = before.lines as { id: string }[];
    const spoken = await readSpokenLines(call, id);
    if (spoken.some((lineId) => kept.every((line) => line.id !== lineId))) {
      const reason = '里加的台词已经有配音，或者正在生成。去掉台词，配音就接不回来了';
      throw moved(what, reason);
    }
  }
  await call('PATCH', `/api/${what}/${id}`, {
    version: now.version,
    saveId: beforeSaveId,
    ...before,
  });
}

async function undoFinal(
  db: Kysely<Database>,
  call: Call,
  { episodeId, saveId, before, beforeSaveId }: Step<'final'>,
): Promise<void> {
  const now = await db
    .selectFrom('final_cuts')
    .select(['version', 'save_id'])
    .where('episode_id', '=', episodeId)
    .executeTakeFirst();
  if (now?.save_id !== saveId) {
    throw new ApiError(409, 'version_conflict', '成片的设置之后又改过了，没有改回去');
  }
  await call('PATCH', `/api/episodes/${episodeId}/final-cut`, {
    version: now.version,
    saveId: beforeSaveId,
    ...before,
  }).catch((error) => {
    // 例如原来用的音乐已经删掉了。
    if (!(error instanceof ApiError)) throw error;
    throw new ApiError(409, 'version_conflict', `没有改回去：${error.message}`);
  });
}

const readShotStates = (db: Kysely<Database>, shotIds: readonly string[]) =>
  Promise.all(shotIds.map((id) => readState(db, 'shots', id)));

/** MV 换回原来切的那一版。 */
async function undoCut(
  db: Kysely<Database>,
  call: Call,
  { episodeId, saveId, before, beforeSaveId, created, seen }: Step<'cut'>,
): Promise<void> {
  const url = `/api/episodes/${episodeId}`;
  const now = await call<SongCut>('GET', `${url}/song-cut`);
  if (now.saveId !== saveId) {
    throw new ApiError(409, 'version_conflict', '切点之后又改过了，没有改回去');
  }
  if (digest(await readShotStates(db, created)) !== seen) {
    const message = '切好之后，新加的镜头又写过内容或者拍过，没有改回去。要改请到“照歌切”';
    throw new ApiError(409, 'version_conflict', message);
  }
  let { version } = now;
  if (before.musicId && before.musicId !== now.song?.musicId) {
    const replaced = await call<SongCut>('POST', `${url}/song`, {
      ...{ musicId: before.musicId, saveId: crypto.randomUUID() },
      replaces: now.song?.musicId ?? null,
    }).catch((error) => {
      if (!(error instanceof ApiError)) throw error;
      throw new ApiError(409, 'version_conflict', `没有改回去：${error.message}`);
    });
    ({ version } = replaced);
  }
  await call('POST', `${url}/song-cut`, {
    ...{ version, saveId: beforeSaveId, shots: before.shots },
    removes: removedFrom(now.shots, before.shots),
    musicId: before.musicId ?? now.song?.musicId,
  });
}

/** 空景和开场图换回原来选的那张，照那一次选的时候记。之后又选过别的就不动。 */
async function undoPick(
  db: Kysely<Database>,
  { sceneId, item, jobId, before, choiceId }: Step<'pick'>,
  userId: string,
): Promise<void> {
  const owner =
    item.kind === 'plate' ? { scene_id: sceneId, side: item.side } : { shot_id: item.shotId };
  const choices = db
    .selectFrom('picture_choices')
    .select(['work_id', 'job_id', 'basis'])
    .where((eb) => eb.and(owner));
  const now = await choices
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!now || now.job_id !== jobId) {
    throw new ApiError(409, 'version_conflict', '之后又选过别的图，没有改回去');
  }
  const old =
    before && choiceId ? await choices.where('id', '=', choiceId).executeTakeFirst() : undefined;
  await db
    .insertInto('picture_choices')
    .values({
      ...{ ...owner, work_id: now.work_id, job_id: before, chosen_by: userId },
      basis: old?.basis ? JSON.stringify(old.basis) : null,
    })
    .execute();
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
      const old = await trx
        .selectFrom('media_files')
        .select('id')
        .where('id', '=', before)
        .executeTakeFirst();
      if (!old) {
        const message = '换下来的那张图已经清理掉了，没有改回去。可以从出好的图里再放一张';
        throw new ApiError(409, 'not_found', message);
      }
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

/**
 * 会动到的先全部锁住，再看有没有人在上面加过东西。不锁的话，看过之后、删掉之前别处刚保存好的会一起被删掉。
 *
 * 先后和提交任务、改分法、换剧本时一样，不然会互相等：作品、集、场、段、镜头，再是角色、造型、地点。
 */
async function lockUndone(
  db: Kysely<Database>,
  workId: string | null,
  steps: readonly UndoStep[],
): Promise<void> {
  const lock = async (
    table: 'works' | 'episodes' | 'scenes' | 'segments' | 'shots' | Editable,
    column: string,
    ids: readonly string[],
  ): Promise<string[]> => {
    if (ids.length === 0) return [];
    const { rows } = await sql<{ id: string }>`
      select id from ${sql.table(table)} where ${sql.ref(column)} = any(${ids}::uuid[])
        order by id for update`.execute(db);
    return rows.map(({ id }) => id);
  };
  const idsOf = (...names: string[]) =>
    steps.flatMap((step) => ('what' in step && names.includes(step.what) ? step.id : []));
  const parentsOf = async (table: 'shots' | 'segments', ids: readonly string[]) => {
    if (ids.length === 0) return [];
    const { rows } = await sql<{ scene_id: string }>`
      select distinct scene_id from ${sql.table(table)} where id = any(${ids}::uuid[])`.execute(db);
    return rows.map((row) => row.scene_id);
  };
  // 上传图之类的先锁造型，再写带作品外键的记录，所以不能用 for update，不然会互相等。要删掉作品时才用。
  await sql`select from works where id = ${workId} for no key update`.execute(db);
  await lock('works', 'id', idsOf('works'));
  const episodes = await lock('episodes', 'id', [
    ...idsOf('episodes'),
    ...steps.flatMap((step) => (step.kind === 'cut' ? step.episodeId : [])),
  ]);
  const { rows: scenes } = await sql<{ id: string }>`
    select id from scenes where episode_id = any(${episodes}::uuid[])
      or id = any(${[
        ...idsOf('scenes'),
        ...(await parentsOf('shots', idsOf('shots'))),
        ...(await parentsOf('segments', idsOf('segments'))),
      ]}::uuid[])
      order by id for update`.execute(db);
  const sceneIds = scenes.map(({ id }) => id);
  await lock('segments', 'scene_id', sceneIds);
  await lock('shots', 'scene_id', sceneIds);
  const looks = idsOf('looks', 'look');
  const { rows: owners } = await sql<{ character_id: string }>`
    select character_id from looks where id = any(${looks}::uuid[])`.execute(db);
  await lock('characters', 'id', [
    ...idsOf('characters'),
    ...steps.flatMap((step) => (step.kind === 'aliases' ? step.characterId : [])),
    ...owners.map((row) => row.character_id),
  ]);
  await lock('looks', 'character_id', idsOf('characters'));
  await lock('looks', 'id', looks);
  await lock('locations', 'id', idsOf('locations', 'location'));
}

/** 哪几句台词已经有配音，或者正在生成。去掉它们，配音就不再属于任何台词。 */
export const readSpokenLines = async (call: Call, shotId: string): Promise<string[]> => {
  const { lines } = await call<ShotJobs>('GET', `/api/shots/${shotId}/jobs`);
  return lines
    .filter(({ takes, pending }) => pending || takes.length > 0)
    .map(({ lineId }) => lineId);
};

async function removeAliases(
  call: Call,
  { characterId, names, saveId, beforeSaveId }: Extract<UndoStep, { kind: 'aliases' }>,
): Promise<void> {
  const url = `/api/characters/${characterId}`;
  const now = await call<Character>('GET', url).catch((error) => {
    if (error instanceof ApiError && error.code === 'not_found') return null;
    throw error;
  });
  const aliases = now?.aliases.filter((name) => !names.includes(name));
  // 角色已经删掉，或者别名已经由主人去掉了。
  if (!now || aliases?.length === now.aliases.length) return;
  // 之后没有改过的，内容又是加别名之前的那一次了，所以前面的几步还能接着改回去。
  const isSame = now.saveId === saveId && beforeSaveId;
  await call('PATCH', url, {
    version: now.version,
    saveId: isSame ? beforeSaveId : crypto.randomUUID(),
    aliases,
  });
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
      // MV 那一集是和作品一起建的，没有选过歌、切过镜头的一起删。写在一条语句里，删不掉时两样都还在。
      await db
        .with('gone', (trx) =>
          trx
            .deleteFrom('episodes')
            .where('work_id', '=', id)
            .where((eb) =>
              eb.exists(
                eb
                  .selectFrom('works')
                  .select('id')
                  .where('id', '=', id)
                  .where('work_kind', '=', 'mv'),
              ),
            )
            .where(({ not, exists, selectFrom }) =>
              not(
                exists(
                  selectFrom('final_cuts')
                    .select('episode_id')
                    .whereRef('final_cuts.episode_id', '=', 'episodes.id'),
                ),
              ),
            ),
        )
        .deleteFrom('works')
        .where('id', '=', id)
        .execute();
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
  return state ? digest(state) : null;
}
const digest = (state: unknown) =>
  createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 32);

/** 段上面的东西：站位、另选的模型和生成记录。不看保存编号：合起来又拆开的，内容一样就算没有动过。 */
async function readSegmentStates(db: Kysely<Database>, ids: readonly string[]) {
  const { rows } = await sql<{ id: string; previzes: number }>`
    select id, blocking, video_model, (
        select count(*)::int from jobs where jobs.segment_id = segments.id
      ) as jobs, (
        select count(*)::int from previzes where previzes.segment_id = segments.id
      ) as previzes
      from segments where id = any(${ids}::uuid[]) order by id`.execute(db);
  // 没有白模的不写，以前存下的才对得上。
  return rows.map(({ previzes, ...row }) => (previzes > 0 ? { ...row, previzes } : row));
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
      // 主人做过、定过标准音的，不能跟着角色一起删。没有的不写，以前存下的才对得上。
      const voices = await db
        .selectFrom('reference_voices')
        .select(['id', 'approved_at'])
        .where('character_id', '=', id)
        .orderBy('id')
        .execute();
      return { ...row, looks: states, ...(voices.length > 0 ? { voices } : {}) };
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
      // 没有选过的不写，以前存下的才对得上。
      const sheet = what === 'looks' ? await readPickedSheet(db, id) : null;
      return { ...row, images, jobs: jobs.length, ...(sheet && { sheet }) };
    }
    case 'shots': {
      const row = await db
        .selectFrom('shots')
        .select(['save_id', 'segment_id'])
        .where('shots.id', '=', id)
        .executeTakeFirst();
      if (!row) return null;
      const jobs = await db.selectFrom('jobs').select('id').where('shot_id', '=', id).execute();
      // 合成过一段又拆开的，在那一段里生成过的也算。
      const { rows: earlier } = await sql<{ id: string }>`
        select id from segments where ${id}::uuid = any(retired_shots) and exists (
          select from jobs where jobs.segment_id = segments.id
        ) order by id`.execute(db);
      const segments = await readSegmentStates(db, [
        row.segment_id,
        ...earlier.map((one) => one.id),
      ]);
      // 主人以前在舞台上给它摆过机位。没有的不写，以前存下的才对得上。
      const staged = await db
        .selectFrom('stages')
        .select('save_id')
        .where(IS_STAGED)
        .where(sql<boolean>`content -> 'shots' @> ${JSON.stringify([{ shotId: id }])}::jsonb`)
        .executeTakeFirst();
      const pictures = await countPictures(db, { sceneIds: [], shotIds: [id] });
      return {
        ...{ ...row, segments, jobs: jobs.length },
        ...(staged && { staged }),
        ...(pictures && { pictures }),
      };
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
      const stage = await db
        .selectFrom('stages')
        .select('save_id')
        .where('scene_id', '=', id)
        .where(IS_STAGED)
        .executeTakeFirst();
      const pictures = await countPictures(db, { sceneIds: [id], shotIds: [] });
      return { ...row, shots: states, ...(stage && { stage }), ...(pictures && { pictures }) };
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
        .leftJoin('shots', 'shots.id', 'jobs.shot_id')
        .leftJoin('segments', 'segments.id', 'jobs.segment_id')
        .innerJoin('scenes', (join) =>
          join.on((eb) =>
            eb('scenes.id', '=', eb.fn.coalesce('shots.scene_id', 'segments.scene_id')),
          ),
        )
        .select('jobs.id')
        .where('scenes.episode_id', '=', id)
        .execute();
      // 主人配好的字幕、音乐和裁切，还有导出过的，删掉这一集时会一起没有。没有时不写进来：以前记下的办法里没有这一项，加了就对不上。
      const cut = await db
        .selectFrom('final_cuts')
        .select('save_id')
        .where('episode_id', '=', id)
        .where(IS_CUT)
        .executeTakeFirst();
      const exports = await db
        .selectFrom('exports')
        .select('id')
        .where('episode_id', '=', id)
        .execute();
      const previzes = await db
        .selectFrom('previzes')
        .innerJoin('segments', 'segments.id', 'previzes.segment_id')
        .innerJoin('scenes', 'scenes.id', 'segments.scene_id')
        .select('previzes.id')
        .where('scenes.episode_id', '=', id)
        .execute();
      const stages = await db
        .selectFrom('stages')
        .innerJoin('scenes', 'scenes.id', 'stages.scene_id')
        .select('stages.save_id')
        .where('scenes.episode_id', '=', id)
        .where(IS_STAGED)
        .orderBy('stages.scene_id')
        .execute();
      const pictures = await countPictures(db, {
        sceneIds: scenes.map((scene) => scene.id),
        shotIds: shots.map((shot) => shot.id),
      });
      return {
        ...{ ...row, scenes, segments, shots, jobs: jobs.length },
        ...(pictures ? { pictures } : {}),
        ...(previzes.length > 0 ? { previzes: previzes.length } : {}),
        ...(stages.length > 0 ? { stages } : {}),
        ...(cut ? { cut } : {}),
        ...(exports.length > 0 ? { exports: exports.length } : {}),
      };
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
