import type { Database } from '@green-fruit/db';
import type { SelectOnly } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { anyOf } from './any-of.ts';
import { listCandidates } from './candidates.ts';
import { ApiError } from './errors.ts';
import { lockEpisode } from './rescript-state.ts';
import { readSegments } from './segments.ts';
import { readMadeStages, type SegmentStage } from './stages.ts';

/** 说明里最多写这么多段，其余的只说个数。 */
const NAMED = 5;

/**
 * 一集里几段各自唯一的候选，一起选用。先锁住这一集再核对：有一段和看到的不一样，就一段都不选用，
 * 并写明是哪几个镜头、为什么。已经选用了同一个的不用再记，所以没收到回答时原样再发一次没有关系。
 */
export async function selectOnly(
  db: Kysely<Database>,
  {
    episodeId,
    choices,
    userId,
  }: { episodeId: string; choices: SelectOnly['choices']; userId: string },
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockEpisode(trx, episodeId);
    const ids = choices.map(({ segmentId }) => segmentId);
    // 只认这一集里现在的段：别的集的，合成一段、拆开或删掉之后不再用的，都读不到镜头。
    const shots = await trx
      .selectFrom('shots')
      .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
      .select(['shots.number', 'shots.segment_id', 'shots.work_id'])
      .where('scenes.episode_id', '=', episodeId)
      .where('shots.segment_id', '=', anyOf(ids))
      .orderBy('scenes.position')
      .orderBy('shots.position')
      .execute();
    const shotsOf = Map.groupBy(shots, (shot) => shot.segment_id);
    if (shotsOf.size < ids.length) {
      const message = '有镜头刚合成一段、拆开或者删掉了，所以一个都没有选用。请看过最新的再选';
      throw new ApiError(409, 'version_conflict', message);
    }
    const listed = await listCandidates(trx, ids);
    const left = choices.filter(
      ({ segmentId, jobId }) => listed.get(segmentId)?.selection?.jobId !== jobId,
    );
    const stages = await readMadeStages(
      trx,
      await readSegments(
        trx,
        left.map(({ segmentId }) => segmentId),
      ),
    );
    const problems = left.flatMap(({ segmentId, jobId }) => {
      const stage = stages.get(segmentId);
      if (stage?.onlyCandidate === jobId) return [];
      const numbers = shotsOf.get(segmentId)?.map(({ number }) => number);
      return [`镜头 ${numbers?.join('、')} ${whyNot(stage)}`];
    });
    if (problems.length > 0) {
      const named = problems.slice(0, NAMED).join('；');
      const more = problems.length > NAMED ? `；另有 ${problems.length - NAMED} 处` : '';
      // 上一次其实成功了、只是没收到回答时，别的已经选用着，不能说一个都没有。
      const done = choices.length - left.length;
      const rest = done > 0 ? `别的 ${done} 段已经选用了` : '所以一个都没有选用';
      const message = `${named}${more}。${rest}，请看过最新的再选`;
      throw new ApiError(409, 'version_conflict', message);
    }
    if (left.length === 0) return;
    await trx
      .insertInto('selections')
      .values(
        left.map(({ segmentId, jobId }) => ({
          work_id: shotsOf.get(segmentId)?.[0]?.work_id as string,
          segment_id: segmentId,
          job_id: jobId,
          selected_by: userId,
        })),
      )
      .execute();
  });
}

function whyNot(stage: SegmentStage | undefined): string {
  if (!stage || stage.onlyCandidate) return '没有这个候选';
  if (stage.hasSelection) return '在别处选用了另一个候选';
  if (stage.candidates > 1) return `现在有 ${stage.candidates} 个候选`;
  if (stage.stage === 'expired') return `的候选可能过期了（${stage.reasons.join('，')}）`;
  return '刚取消过选用';
}
