import { isDeepStrictEqual } from 'node:util';
import type { Database } from '@green-fruit/db';
import {
  type DetectedChange,
  deliveryFor,
  followsDelivery,
  type SpeechInput,
} from '@green-fruit/models';
import {
  completeLineDelivery,
  completeVoiceDelivery,
  describeDelivery,
  type LineDelivery,
  moveSounds,
  type Selection,
  type SpokenDelivery,
  type Take,
  type VoiceDelivery,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { readAcceptances, readSelections, toFreshness } from './freshness.ts';
import { findVoice } from './voices.ts';

export const voiceName = (id: string | null) => {
  if (!id) return '没有选音色';
  return findVoice(id)?.name ?? '已经不在列表里的音色';
};

/** 一次配音用的声音。 */
export const voiceOf = ({ uploaded, voiceId }: { uploaded: boolean; voiceId: string }) =>
  uploaded ? '自己上传的录音' : voiceName(voiceId);

/** 只取配音内容里的一项，不读整份。没有写的算 false。 */
export const isTrue = <K extends 'uploaded' | 'quiet'>(field: K) =>
  sql<boolean>`coalesce((input->>${sql.lit(field)})::boolean, false)`.as(field);

/** 配音看的几样：台词、音色和怎么念。 */
export interface SpokenLine {
  id: string;
  text: string;
  voiceId: string | null;
  delivery: SpokenDelivery;
}

/** 一句台词用说话的人现在的音色会怎么念。 */
export function toSpokenLine<T extends { text: string; delivery: Partial<LineDelivery> }>(
  line: T,
  speaker: { voice_id: string | null; delivery: Partial<VoiceDelivery> } | undefined,
): Omit<T, 'delivery'> & { voiceId: string | null; delivery: SpokenDelivery } {
  const voiceId = speaker?.voice_id ?? null;
  const own = completeLineDelivery(line.delivery);
  const usual = completeVoiceDelivery(speaker?.delivery ?? {});
  return { ...line, voiceId, delivery: deliveryFor(voiceId, line.text, own, usual) };
}

export interface LineTakes {
  takes: Take[];
  selection: Selection | null;
  current: Take | null;
  /** 每个候选的改动，包括不给人看的部分，确认时存下来。 */
  detected: Map<string, DetectedChange[]>;
}

/**
 * 每句台词的全部配音候选，以及现在用哪一个。选用过的一直用它，新的不会自动替换。
 * 没有选用时自动用没有过期的，这样平常不用一句句去选：先用自己上传的录音，再用生成的，都是新的在前。
 * 录音不能被模拟的提示音自动换掉。
 */
export async function readLineTakes(
  db: Kysely<Database>,
  lines: readonly SpokenLine[],
): Promise<Map<string, LineTakes>> {
  if (lines.length === 0) return new Map();
  const ids = lines.map((line) => line.id);
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select([
      'jobs.id',
      'jobs.line_id',
      sql<string>`jobs.input->>'text'`.as('text'),
      sql<string>`jobs.input->>'voiceId'`.as('voice_id'),
      sql<SpokenDelivery | null>`jobs.input->'delivery'`.as('delivery'),
      isTrue('uploaded'),
      isTrue('quiet'),
      'jobs.simulated',
      'jobs.cost_cents',
      'jobs.created_at',
      'media.id as media_id',
      'media.content_type',
      'media.duration_ms',
    ])
    .where('jobs.kind', '=', 'speech')
    .where('jobs.status', '=', 'succeeded')
    .where('jobs.line_id', '=', anyOf(ids))
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();
  const acceptances = await readAcceptances(
    db,
    rows.map((row) => row.id),
  );
  const selections = await readSelections(db, 'line_id', ids);
  const rowsOf = Map.groupBy(rows, (row) => row.line_id);

  return new Map(
    lines.map((line) => {
      const detected = new Map<string, DetectedChange[]>();
      const takes = (rowsOf.get(line.id) ?? []).map((row): Take => {
        const input = {
          text: row.text,
          voiceId: row.voice_id,
          delivery: row.delivery ?? {},
          uploaded: row.uploaded,
        };
        const changes = changesOfTake(input, line);
        detected.set(row.id, changes);
        return {
          jobId: row.id,
          result: {
            mediaId: row.media_id,
            contentType: row.content_type,
            durationMs: row.duration_ms ?? 0,
          },
          simulated: row.simulated,
          uploaded: row.uploaded,
          quiet: row.quiet,
          costCents: row.cost_cents,
          createdAt: row.created_at.toISOString(),
          text: input.text,
          voice: voiceOf(input),
          delivery: input.delivery,
          ...toFreshness(changes, acceptances.get(row.id)),
        };
      });
      const selection = selections.get(line.id) ?? null;
      const current = selection
        ? takes.find((take) => take.jobId === selection.jobId)
        : (takes.find((take) => take.uploaded && !take.expired) ??
          takes.find((take) => !take.expired) ??
          takes[0]);
      return [line.id, { takes, selection, current: current ?? null, detected }];
    }),
  );
}

/** 配音只取决于原文、音色和怎么念。语气只写进视频提示词。 */
function changesOfTake(
  input: Pick<SpeechInput, 'text' | 'voiceId'> & { uploaded: boolean; delivery: SpokenDelivery },
  line: SpokenLine,
): DetectedChange[] {
  const changes: DetectedChange[] = [];
  if (input.text !== line.text) {
    changes.push({
      key: 'text',
      value: line.text,
      what: '台词改了',
      before: input.text,
      after: line.text,
    });
  }
  // 录音是人自己的声音，和角色选的音色没有关系。
  if (!input.uploaded && input.voiceId !== line.voiceId) {
    changes.push({
      key: 'voice',
      value: line.voiceId ?? '',
      what: '音色换了',
      before: voiceName(input.voiceId),
      after: voiceName(line.voiceId),
    });
  }
  // 有一边用不上怎么念时，换了音色已经说明了。
  if (!input.uploaded && followsDelivery(input.voiceId) && followsDelivery(line.voiceId)) {
    // 台词改了，插在里面的声音跟着挪了地方，不算改了怎么念。
    const { sounds } = input.delivery;
    const before = sounds
      ? { ...input.delivery, sounds: moveSounds(input.text, line.text, sounds) }
      : input.delivery;
    if (!isDeepStrictEqual(before, line.delivery)) {
      changes.push({
        key: 'delivery',
        value: JSON.stringify(line.delivery),
        what: '怎么念改了',
        before: describeDelivery(input.delivery, input.text) || '全部自动',
        after: describeDelivery(line.delivery, line.text) || '全部自动',
      });
    }
  }
  return changes;
}
