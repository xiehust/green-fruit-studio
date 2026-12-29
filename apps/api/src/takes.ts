import type { Database } from '@green-fruit/db';
import type { DetectedChange, SpeechInput } from '@green-fruit/models';
import type { Selection, Take } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { readAcceptances, readSelections, toFreshness } from './freshness.ts';
import { VOICES } from './voices.ts';

export const voiceName = (id: string | null) => {
  if (!id) return '没有选音色';
  return VOICES.find((voice) => voice.id === id)?.name ?? '已经不在列表里的音色';
};

/** 一次配音用的声音。 */
export const voiceOf = ({ uploaded, voiceId }: SpeechInput) =>
  uploaded ? '自己上传的录音' : voiceName(voiceId);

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
  lines: readonly { id: string; text: string; voiceId: string | null }[],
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
      'jobs.input',
      'jobs.simulated',
      'jobs.cost_cents',
      'jobs.created_at',
      'media.id as media_id',
      'media.content_type',
      'media.duration_ms',
    ])
    .where('jobs.kind', '=', 'speech')
    .where('jobs.status', '=', 'succeeded')
    .where('jobs.line_id', 'in', ids)
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();
  const acceptances = await readAcceptances(
    db,
    rows.map((row) => row.id),
  );
  const selections = await readSelections(db, 'line_id', ids);

  return new Map(
    lines.map((line) => {
      const detected = new Map<string, DetectedChange[]>();
      const takes = rows
        .filter((row) => row.line_id === line.id)
        .map((row): Take => {
          const input = row.input as SpeechInput;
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
            uploaded: input.uploaded === true,
            quiet: input.quiet === true,
            costCents: row.cost_cents,
            createdAt: row.created_at.toISOString(),
            text: input.text,
            voice: voiceOf(input),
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

/** 配音只取决于原文和音色。语气只写进视频提示词。 */
function changesOfTake(
  input: SpeechInput,
  line: { text: string; voiceId: string | null },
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
  return changes;
}
