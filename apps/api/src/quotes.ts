import type { Database } from '@green-fruit/db';
import { isOverdue, type NewJob } from '@green-fruit/jobs';
import { modeOf, SPEECH_MODEL, type VideoInput, videoModelId } from '@green-fruit/models';
import { checkVideoModel, type ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type LineSpeech,
  type SegmentPreview,
  type Shot,
  VIDEO_MODE_LABELS,
  type VideoOffer,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { fingerprintOf } from './freshness.ts';
import type { SegmentContent } from './segments.ts';
import { readLineTakes } from './takes.ts';
import { describeMode } from './video-models.ts';
import { VOICES } from './voices.ts';

export interface VideoQuote {
  preview: SegmentPreview;
  /** 镜头本身还没填好的地方。 */
  unfilled: string[];
  /** 还缺能用的配音。 */
  unspoken: string[];
  /** 能提交时才有。 */
  job: {
    input: Omit<VideoInput, 'scenario'>;
    shot: Shot;
    /** 用哪个供应商的密钥。模拟的为 null。 */
    providerId: string | null;
  } | null;
}

/**
 * 按现在已保存的内容，算出会发什么、要多少钱、还缺什么。
 *
 * 报价的指纹由要提交的全部内容和价格算出。界面提交时带回来，和重新算的对不上，
 * 说明看过报价之后内容或价格又变了，就不提交。
 */
export async function quoteVideo(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  {
    id,
    videoModel,
    videoMode,
    shots,
    snapshot,
    ready: approved,
    problems,
    speechProblems,
    notes,
    links,
    takes,
  }: SegmentContent,
): Promise<VideoQuote> {
  const { label: modelLabel, simulated } = videoModel;
  const model = { videoModel: videoModelId(videoModel), modelLabel };
  const [shot] = shots;
  if (!approved || !shot) {
    return {
      unfilled: problems,
      unspoken: speechProblems,
      job: null,
      preview: {
        request: null,
        ...model,
        problems,
        notes,
        links,
        replacements: [],
        estimated: false,
        quote: null,
        offers: [],
      },
    };
  }

  const prepared = videoModel.prepare(snapshot);
  const { prompt, durationSeconds, materials } = prepared.request;
  const imageIds = materials.flatMap((one) => (one.kind === 'image' ? [one.mediaId] : []));
  const input = {
    snapshot,
    request: {
      prompt,
      durationSeconds,
      aspectRatio: snapshot.aspectRatio,
      imageIds,
      audio: materials.some((one) => one.kind === 'audio'),
    },
  };
  const access = await checkVideoModel(db, runtime, videoModel);
  const allProblems = [
    ...prepared.problems,
    ...speechProblems,
    ...('problem' in access ? [access.problem] : []),
  ];
  const beeps =
    !simulated && [...takes.values()].some(({ current }) => current?.simulated && !current.expired);
  // 称呼和别名只影响提示词，提示词已经算在里面。只改了别名、提示词没有变时，报价仍然有效。
  const { names, ...content } = snapshot;
  const usual = modeOf(videoModel, videoMode);
  const pending = simulated ? NOTHING_PENDING : await readPending(db, id);
  const offers = [usual, ...videoModel.modes.filter((mode) => mode !== usual)].map((spec) => {
    const cents = spec.cents({ seconds: durationSeconds, images: imageIds.length });
    const { model: name } = videoModel;
    return {
      ...describeMode(spec, runtime),
      cents,
      // 别的页面刚提交过时，旧报价不能再用，这样才看得到“还有任务没有结果”。
      fingerprint: fingerprintOf([
        ...[name, simulated, spec.mode, content, input.request, cents],
        pending.jobIds,
      ]),
    };
  });
  const [{ mode, cents, fingerprint }] = offers as [VideoOffer];
  const isReady = allProblems.length === 0;
  return {
    unfilled: prepared.problems,
    unspoken: speechProblems,
    job: 'providerId' in access && isReady ? { input, shot, providerId: access.providerId } : null,
    preview: {
      ...prepared,
      problems: allProblems,
      links,
      ...model,
      notes: [...notes, ...prepared.notes, ...(beeps ? [SIMULATED_SPEECH] : []), ...pending.notes],
      estimated: snapshot.shots.some((one) => one.lines.some((line) => line.speech === null)),
      quote: isReady ? { mode, cents, fingerprint, simulated } : null,
      offers: isReady ? offers : [],
    },
  };
}

interface Pending {
  jobIds: string[];
  notes: string[];
}
const NOTHING_PENDING: Pending = { jobIds: [], notes: [] };

/**
 * 同一段里已经花了钱、或者以后可能花钱的真实任务，免得再付一次：还没有结果的、付了钱还没有下载下来的，
 * 以及人不再等、但供应商可能还在做的。批量可能要等几天，容易忘记已经交过一次。
 */
async function readPending(db: Kysely<Database>, segmentId: string): Promise<Pending> {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'video_mode', 'status', 'stopped_at', 'overdue_at'])
    .where('segment_id', '=', segmentId)
    .where('kind', '=', 'video')
    .where('simulated', '=', false)
    .where('status', 'not in', ['succeeded'])
    .orderBy('id')
    .execute();
  const paid = rows.filter(
    ({ status }) => status === 'downloading' || status === 'download_failed',
  );
  const waiting = rows.filter(
    (row) =>
      ['queued', 'submitting', 'submitted', 'unknown'].includes(row.status) ||
      (row.stopped_at !== null && row.overdue_at !== null && !isOverdue(row)),
  );
  const modes = [...new Set(waiting.map((row) => VIDEO_MODE_LABELS[row.video_mode ?? 'realtime']))];
  return {
    jobIds: [...waiting, ...paid].map(({ id }) => id),
    notes: [
      ...(paid.length > 0
        ? [
            `这一段有 ${paid.length} 个视频已经付费，还没有下载下来。请先把它下载好，不用再花钱；现在再生成一个，要另外付一次`,
          ]
        : []),
      ...(waiting.length > 0
        ? [
            `这一段还有 ${waiting.length} 个任务没有结果（${modes.join('、')}），提交之后不能取消。再提交一次，每一份都可能扣费`,
          ]
        : []),
    ],
  };
}

const SIMULATED_SPEECH =
  '这一段的配音是模拟的提示音，不是人在说话。现在用真实的视频模型生成要花钱，但对白和口型都不能用';

export interface SpeechQuote extends LineSpeech {
  /** 能生成时才有。 */
  job: NewJobBase | null;
}
type NewJobBase = Omit<NewJob, 'input'> & {
  input: { text: string; voiceId: string; characterId: string };
};

/** 一个镜头每句台词的配音：现在用哪一次，重新生成要多少钱，为什么不能生成。 */
export async function quoteSpeech(db: Kysely<Database>, shot: Shot): Promise<SpeechQuote[]> {
  if (shot.lines.length === 0) return [];
  const characters = await db
    .selectFrom('characters')
    .select(['id', 'name', 'voice_id'])
    .where('work_id', '=', shot.work.id)
    .execute();
  const lines = shot.lines.map((line) => {
    const character = characters.find(({ id }) => id === line.characterId);
    return { ...line, name: character?.name ?? '', voiceId: character?.voice_id ?? null };
  });
  const takes = await readLineTakes(db, lines);
  const pending = await db
    .selectFrom('jobs')
    .select('line_id')
    .where(
      'line_id',
      'in',
      lines.map(({ id }) => id),
    )
    .where('status', 'in', ['queued', 'submitting', 'unknown', 'downloading', 'download_failed'])
    .execute();

  return lines.map(({ id, text, name, voiceId, characterId }) => {
    const characterCount = SPEECH_MODEL.characters(text);
    const cents = SPEECH_MODEL.cents(characterCount);
    const isPending = pending.some((job) => job.line_id === id);
    const known = VOICES.some((voice) => voice.id === voiceId);
    const problem = !voiceId
      ? `${name}还没有选音色`
      : !known
        ? `${name}的音色已经不在列表里，请重新选择`
        : characterCount > SPEECH_MODEL.maxCharacters
          ? '台词太长'
          : null;
    const { takes: candidates = [], selection = null, current = null } = takes.get(id) ?? {};
    return {
      lineId: id,
      takes: candidates,
      selection,
      currentId: current?.jobId ?? null,
      take: current && !current.expired ? current.result : null,
      pending: isPending,
      cents,
      problem,
      fingerprint: fingerprintOf([
        SPEECH_MODEL.model,
        SPEECH_MODEL.simulated,
        text,
        voiceId,
        cents,
        // 看到的时候最新的是哪一次。别的页面刚配好时，旧页面不会再花一次钱。不能看“现在用的”，
        // 因为选用之后再重做，用的还是原来那次。
        candidates[0]?.jobId ?? null,
      ]),
      job:
        voiceId && !problem
          ? {
              item: id,
              kind: 'speech',
              segmentId: null,
              shotId: shot.id,
              lineId: id,
              shotNumber: shot.number,
              input: { text, voiceId, characterId },
              estimatedCents: cents,
            }
          : null,
    };
  });
}
