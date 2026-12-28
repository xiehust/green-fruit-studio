import type { Database } from '@green-fruit/db';
import type { SpeechInput } from '@green-fruit/models';
import type { Job, JobResult } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import type { ReceivedInfo } from './transitions.ts';

/** 按条件读取任务，新的在前，附带全部步骤和结果。 */
export async function readJobs(
  db: Kysely<Database>,
  filter: { id: string } | { workId: string } | { shotId: string; segmentId: string },
): Promise<Job[]> {
  const query = db
    .selectFrom('jobs')
    .innerJoin('users', 'users.id', 'jobs.created_by')
    .selectAll('jobs')
    .select('users.username')
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc');
  const rows = await ('id' in filter
    ? query.where('jobs.id', '=', filter.id)
    : 'workId' in filter
      ? query.where('jobs.work_id', '=', filter.workId)
      : query.where((eb) =>
          eb.or([
            eb('jobs.shot_id', '=', filter.shotId),
            eb('jobs.segment_id', '=', filter.segmentId),
          ]),
        )
  ).execute();
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];

  const events = await db
    .selectFrom('job_events as event')
    .leftJoin('users', 'users.id', 'event.user_id')
    .select(['event.job_id', 'event.status', 'event.message', 'event.created_at', 'users.username'])
    .where('event.job_id', 'in', ids)
    .orderBy('event.created_at')
    .orderBy('event.id')
    .execute();
  const results = await readResults(db, ids);
  const received = await db
    .selectFrom('received_results')
    .select(['job_id', 'media_id', 'info'])
    .where('job_id', 'in', ids)
    .execute();
  const receivedOf = (id: string): JobResult | null => {
    const row = received.find(({ job_id }) => job_id === id);
    if (!row?.media_id || !row.info) return null;
    const { contentType, durationMs } = row.info as ReceivedInfo;
    return { mediaId: row.media_id, contentType, durationMs };
  };

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    simulated: row.simulated,
    modelLabel: row.model_label,
    status: row.status,
    problem: row.problem,
    providerStatus: row.provider_status,
    providerJobId: row.provider_job_id,
    cancelRequested: row.cancel_requested_at !== null,
    shotNumber: row.shot_number,
    shotId: row.shot_id,
    text: row.kind === 'speech' ? (row.input as SpeechInput).text : '',
    lineId: row.line_id,
    estimatedCents: row.estimated_cents,
    costCents: row.cost_cents,
    costState: row.cost_state,
    createdAt: row.created_at.toISOString(),
    createdBy: row.username,
    result: results.get(row.id) ?? null,
    received: receivedOf(row.id),
    events: events
      .filter((event) => event.job_id === row.id)
      .map((event) => ({
        at: event.created_at.toISOString(),
        status: event.status,
        message: event.message,
        by: event.username,
      })),
  }));
}

/** 任务下载回来的音频或视频。 */
export type AudioVideoFile = JobResult;

async function readResults(
  db: Kysely<Database>,
  jobIds: string[],
): Promise<Map<string, AudioVideoFile>> {
  const rows = await db
    .selectFrom('job_files as file')
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['file.job_id', 'media.id', 'media.content_type', 'media.duration_ms'])
    .where('file.role', '=', 'result')
    .where('file.job_id', 'in', jobIds)
    .execute();
  return new Map(
    rows.map((row) => [
      row.job_id,
      { mediaId: row.id, contentType: row.content_type, durationMs: row.duration_ms ?? 0 },
    ]),
  );
}

/**
 * 每句台词现在能用的配音：原文和音色都和现在一致的最新一次。改了原文或换了音色，旧的就不再用，
 * 改回去又能用。
 */
export async function currentTakes(
  db: Kysely<Database>,
  lines: readonly { id: string; text: string; voiceId: string | null }[],
): Promise<Map<string, AudioVideoFile & { jobId: string }>> {
  const takes = new Map<string, AudioVideoFile & { jobId: string }>();
  if (lines.length === 0) return takes;
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'line_id', 'input'])
    .where('kind', '=', 'speech')
    .where('status', '=', 'succeeded')
    .where(
      'line_id',
      'in',
      lines.map((line) => line.id),
    )
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const chosen = lines.flatMap((line) => {
    const row = rows.find(({ line_id, input }) => {
      const { text, voiceId } = input as SpeechInput;
      return line_id === line.id && text === line.text && voiceId === line.voiceId;
    });
    return row ? [{ lineId: line.id, jobId: row.id }] : [];
  });
  if (chosen.length === 0) return takes;
  const results = await readResults(
    db,
    chosen.map(({ jobId }) => jobId),
  );
  for (const { lineId, jobId } of chosen) {
    const result = results.get(jobId);
    if (result) takes.set(lineId, { ...result, jobId });
  }
  return takes;
}
