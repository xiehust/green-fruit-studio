import type { Database } from '@green-fruit/db';
import { snapshotHash, type VideoModel } from '@green-fruit/models';
import { checkVideoModel, type ModelRuntime } from '@green-fruit/models/sand-ai';
import type { Candidate, ShotProgress, ShotStage } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { compareCandidates, listCandidates } from './candidates.ts';
import { assembleQuote, type VideoQuote } from './quotes.ts';
import type { SegmentContent } from './segments.ts';

/** 一段做到了哪一步。同一段里的镜头都一样。 */
export type SegmentStage = Pick<
  ShotProgress,
  'stage' | 'reasons' | 'videoId' | 'candidates' | 'hasSelection' | 'onlyCandidate'
>;

/** 每段做到了哪一步。要在 readConsistently 里调用。 */
export async function readStages(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  contents: ReadonlyMap<string, SegmentContent>,
): Promise<Map<string, SegmentStage>> {
  const made = await readMadeStages(db, contents);
  const unmade = [...contents].filter(([id]) => !made.has(id));
  // 每个模型只查一次能不能用。模型只有几个，所以查询次数不随镜头增加。
  const accesses = new Map<VideoModel, Awaited<ReturnType<typeof checkVideoModel>>>();
  for (const model of new Set(unmade.map(([, { videoModel }]) => videoModel))) {
    accesses.set(model, await checkVideoModel(db, runtime, model));
  }
  const stages = unmade.flatMap(([id, content]) => {
    const access = accesses.get(content.videoModel);
    return access
      ? [[id, stageOfUnmade(assembleQuote(runtime, content, { access }))] as const]
      : [];
  });
  return new Map([...made, ...stages]);
}

/** 已经有候选的各段做到了哪一步。还没有候选的不返回。 */
export async function readMadeStages(
  db: Kysely<Database>,
  contents: ReadonlyMap<string, SegmentContent>,
): Promise<Map<string, SegmentStage>> {
  const picked = await pickCandidates(db, contents);
  return new Map(
    [...picked].map(([id, { isSelected, isWithdrawn, expired, changes, first, count }]) => [
      id,
      {
        stage: expired ? 'expired' : isSelected ? 'selected' : 'to_select',
        reasons: changes,
        videoId: first.mediaId,
        candidates: count,
        hasSelection: isSelected,
        onlyCandidate: count === 1 && !isSelected && !isWithdrawn && !expired ? first.jobId : null,
      },
    ]),
  );
}

interface PickedCandidate {
  /** 现在该看哪一个：选用的；没有选用时是最新的、没有过期的；都过期了就是最新的。 */
  jobId: string;
  mediaId: string;
  isSelected: boolean;
  /** 选用过又取消了。 */
  isWithdrawn: boolean;
  expired: boolean;
  /** 过期的话，哪里改了。 */
  changes: string[];
  /** 选用的，没有选用时是最新的，不管有没有过期。 */
  first: { jobId: string; mediaId: string };
  /** 一共有几个候选。 */
  count: number;
}

/**
 * 每段现在该看哪一个候选，以及它有没有过期。还没有候选的不返回。
 *
 * 只比较用得着的候选：先看选用的那个，没有选用就看最新的，它过期了才看其余的。哈希和现在的一样，
 * 就一定没有过期，也不用比较。
 */
export async function pickCandidates(
  db: Kysely<Database>,
  contents: ReadonlyMap<string, SegmentContent>,
): Promise<Map<string, PickedCandidate>> {
  const listed = [...(await listCandidates(db, [...contents.keys()]))].flatMap(
    ([id, { jobIds, mediaIds, hashes, selection, isWithdrawn }]) => {
      const content = contents.get(id);
      const selected = jobIds.find((jobId) => jobId === selection?.jobId);
      const first = selected ?? jobIds[0];
      if (!content || !first) return [];
      const hash = hashes.get(first);
      const isUnchanged =
        snapshotHash(content.snapshot) === hash ||
        (content.spoken !== null && snapshotHash(content.spoken) === hash);
      const isSelected = selected !== undefined;
      return [{ id, jobIds, first, isSelected, isWithdrawn, isUnchanged, mediaIds }];
    },
  );
  const firsts = await compareCandidates(
    db,
    contents,
    listed.flatMap(({ first, isUnchanged }) => (isUnchanged ? [] : first)),
  );
  const expired = (jobId: string) => firsts.get(jobId)?.candidate.expired ?? false;
  const others = await compareCandidates(
    db,
    contents,
    listed.flatMap(({ jobIds, first, isSelected }) =>
      !isSelected && expired(first) ? jobIds.slice(1) : [],
    ),
  );
  return new Map(
    listed.map(({ id, jobIds, first, isSelected, isWithdrawn, mediaIds }) => {
      const fresh = jobIds.find((jobId) => others.get(jobId)?.candidate.expired === false);
      const jobId = fresh ?? first;
      const isExpired = !fresh && expired(first);
      const mediaOf = (one: string) => mediaIds.get(one) as string;
      return [
        id,
        {
          jobId,
          mediaId: mediaOf(jobId),
          isSelected,
          isWithdrawn,
          expired: isExpired,
          changes: isExpired ? changesOf(firsts.get(first)?.candidate) : [],
          first: { jobId: first, mediaId: mediaOf(first) },
          count: jobIds.length,
        },
      ];
    }),
  );
}

const changesOf = (candidate: Candidate | undefined) => [
  ...new Set(candidate?.changes.map((change) => change.what)),
];

/** 还没有候选的，看差哪一步。 */
function stageOfUnmade({ preview, unfilled, unspoken }: VideoQuote): SegmentStage {
  const at = (stage: ShotStage, reasons: string[] = []) => ({
    stage,
    reasons,
    videoId: null,
    candidates: 0,
    hasSelection: false,
    onlyCandidate: null,
  });
  if (unfilled.length > 0) return at('incomplete', unfilled);
  if (unspoken.length > 0) return at('no_speech', unspoken);
  return preview.quote ? at('not_generated') : at('incomplete', preview.problems);
}
