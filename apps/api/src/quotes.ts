import type { Database } from '@green-fruit/db';
import type { NewShotJob } from '@green-fruit/jobs';
import { SPEECH_MODEL, VIDEO_MODEL, type VideoInput } from '@green-fruit/models';
import type { LineSpeech, SegmentPreview, Shot } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { fingerprintOf } from './freshness.ts';
import type { SegmentContent } from './segments.ts';
import { readLineTakes } from './takes.ts';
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
    shot: Pick<Shot, 'id' | 'number'>;
    cents: number;
  } | null;
}

/**
 * 按现在已保存的内容，算出会发什么、要多少钱、还缺什么。
 *
 * 报价的指纹由要提交的全部内容和价格算出。界面提交时带回来，和重新算的对不上，
 * 说明看过报价之后内容或价格又变了，就不提交。
 */
export function quoteVideo({
  shots,
  snapshot,
  ready: approved,
  problems,
  speechProblems,
  notes,
  links,
}: SegmentContent): VideoQuote {
  const { label: modelLabel, simulated } = VIDEO_MODEL;
  const [shot] = shots;
  if (!approved || !shot) {
    return {
      unfilled: problems,
      unspoken: speechProblems,
      job: null,
      preview: {
        request: null,
        modelLabel,
        problems,
        notes,
        links,
        replacements: [],
        estimated: false,
        quote: null,
      },
    };
  }

  const prepared = VIDEO_MODEL.prepare(snapshot);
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
  const cents = VIDEO_MODEL.cents({ seconds: durationSeconds, images: imageIds.length });
  const allProblems = [...prepared.problems, ...speechProblems];
  const ready = allProblems.length === 0;
  // 称呼和别名只影响提示词，提示词已经算在里面。只改了别名、提示词没有变时，报价仍然有效。
  const { names, ...content } = snapshot;
  const fingerprint = fingerprintOf([VIDEO_MODEL.model, simulated, content, input.request, cents]);
  return {
    unfilled: prepared.problems,
    unspoken: speechProblems,
    job: ready ? { input, shot, cents } : null,
    preview: {
      ...prepared,
      problems: allProblems,
      links,
      modelLabel,
      notes: [...notes, ...prepared.notes],
      estimated: snapshot.shots.some((one) => one.lines.some((line) => line.speech === null)),
      quote: ready ? { cents, fingerprint, simulated } : null,
    },
  };
}

export interface SpeechQuote extends LineSpeech {
  /** 能生成时才有。 */
  job: NewJobBase | null;
}
type NewJobBase = Omit<NewShotJob, 'input'> & {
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
