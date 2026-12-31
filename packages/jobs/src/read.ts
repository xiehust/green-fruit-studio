import type { Database } from '@green-fruit/db';
import {
  type BreakdownInput,
  type ImageInput,
  imageConsoleOf,
  MINIMAX,
  modeOf,
  RECORDING_MODEL,
  resumesOnTopUp,
  type SpeechInput,
  type VideoInput,
  videoModelOf,
} from '@green-fruit/models';
import {
  ACTIVE_STATUSES,
  agentName,
  type Job,
  type JobKind,
  type JobResult,
  type ReferenceKind,
  type TextTokens,
} from '@green-fruit/shared';
import { type Kysely, type Selectable, sql } from 'kysely';
import { isPartialSplit } from './pending.ts';
import { isFreeJob, isGivenUp, isOverdue, isStuck, type ReceivedInfo } from './transitions.ts';

/** 按条件读取任务，新的在前，附带全部步骤和结果。 */
export async function readJobs(
  db: Kysely<Database>,
  filter:
    | { id: string }
    | { ids: readonly string[] }
    | { workId: string; kind?: JobKind }
    | { scriptEpisodeId: string; isPartial?: boolean }
    | { reference: { kind: ReferenceKind; id: string } }
    /** 一场的空景，和里面各个镜头的开场图。 */
    | { sceneId: string }
    | { shotId: string; segmentId: string },
): Promise<Job[]> {
  const query = db
    .selectFrom('jobs')
    .innerJoin('users', 'users.id', 'jobs.created_by')
    .leftJoin('agent_activities', 'agent_activities.id', 'jobs.agent_activity_id')
    .leftJoin('agent_sessions', 'agent_sessions.id', 'agent_activities.session_id')
    .leftJoin('agent_approvals', 'agent_approvals.id', 'jobs.approval_id')
    .leftJoin('shots as opening_shot', 'opening_shot.id', 'jobs.opening_shot_id')
    .selectAll('jobs')
    .select(['users.username', 'agent_activities.quote', 'agent_sessions.client'])
    .select('agent_approvals.allowance_id')
    .select('opening_shot.scene_id as opening_scene_id')
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc');
  const rows = await ('id' in filter
    ? query.where('jobs.id', '=', filter.id)
    : 'ids' in filter
      ? query.where('jobs.id', '=', sql<string>`any(${filter.ids}::uuid[])`)
      : 'workId' in filter
        ? query
            .where('jobs.work_id', '=', filter.workId)
            .$if(filter.kind !== undefined, (own) =>
              own.where('jobs.kind', '=', filter.kind as JobKind),
            )
        : 'scriptEpisodeId' in filter
          ? query
              .where('jobs.script_episode_id', '=', filter.scriptEpisodeId)
              .where(isPartialSplit, '=', filter.isPartial ?? false)
          : 'reference' in filter
            ? query
                // 地点的环境声不算出图，见 ADR 0030。
                .where('jobs.kind', '<>', 'sound')
                .where(
                  filter.reference.kind === 'look' ? 'jobs.look_id' : 'jobs.location_id',
                  '=',
                  filter.reference.id,
                )
            : 'sceneId' in filter
              ? query.where((eb) =>
                  // 镜头挪到别的场去了，它的开场图跟着走。
                  eb.or([
                    eb('jobs.scene_id', '=', filter.sceneId),
                    eb('opening_shot.scene_id', '=', filter.sceneId),
                  ]),
                )
              : query.where((eb) =>
                  eb.or([
                    eb('jobs.shot_id', '=', filter.shotId),
                    eb('jobs.segment_id', '=', filter.segmentId),
                    // 合成一段或拆开之前，拍过这个镜头的。
                    eb('jobs.segment_id', 'in', (inner) =>
                      inner
                        .selectFrom('segments')
                        .select('segments.id')
                        .where(
                          'retired_shots',
                          '@>',
                          sql<string[]>`array[${filter.shotId}]::uuid[]`,
                        ),
                    ),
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
    workId: row.work_id,
    requestId: row.request_id,
    kind: row.kind,
    simulated: row.simulated,
    free: isFreeJob(row),
    stall: stallOf(row),
    uploaded: row.model === RECORDING_MODEL.model,
    modelLabel: row.model_label,
    mode: row.video_mode,
    expiresAt: row.expires_at?.toISOString() ?? null,
    status: row.status,
    problem: row.problem,
    providerStatus: row.provider_status,
    providerJobId: row.provider_job_id,
    cancelRequested: row.cancel_requested_at !== null,
    canCancel: canCancel(row),
    canStopWaiting: isStuck(row),
    canEnd: canEnd(row),
    consoleUrl: consoleUrlOf(row),
    mayStillCharge:
      row.status === 'submitted' && !isOverdue(row) && videoModelOf(row)?.free !== true,
    confirmReasons: row.confirm_reasons ?? [],
    isBusy: isBusy(row),
    resumesOnTopUp:
      row.provider_status === 'paused' && (row.status === 'queued' || resumesOnTopUp(row.problem)),
    stopped: row.stopped_at !== null,
    claimed: row.claimed,
    canResume:
      (row.kind === 'video' || row.kind === 'sound') &&
      (row.stopped_at !== null || row.claimed) &&
      (row.status === 'failed' ||
        row.status === 'cancelled' ||
        // 编号是人填的，可能填错，不用等查完才能改。
        row.status === 'submitted'),
    canDownloadAgain: row.status === 'download_failed' || isGivenUp(row),
    whereToFindId: whereToFindId(row),
    shotNumber: row.shot_number,
    shotNumbers: shotNumbersOf(row),
    shotId: row.shot_id,
    text: textOf(row),
    reference: referenceOf(row),
    stage: stageOf(row),
    imageTarget: row.image_target,
    waitingForPrompt: isWaitingForPrompt(row),
    scriptEpisodeId: row.script_episode_id,
    paragraphs: (row.input as Partial<BreakdownInput>).only ?? null,
    usage: row.usage as TextTokens | null,
    receivedChars: row.received_chars,
    lineId: row.line_id,
    estimatedCents: row.estimated_cents,
    costCents: row.cost_cents,
    costState: row.cost_state,
    createdAt: row.created_at.toISOString(),
    createdBy: row.username,
    origin:
      row.client === null
        ? null
        : {
            agent: agentName(row.client),
            quote: row.quote ?? '',
            approvalId: row.approval_id,
            fromAllowance: row.allowance_id !== null,
          },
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

/** 去哪里核对。模拟的和自己上传的录音没有。 */
function consoleUrlOf(row: Selectable<Database['jobs']>): string | null {
  const { site } = row.input as Partial<SpeechInput>;
  if (site && !row.simulated) return MINIMAX[site].consoleUrl;
  if (row.kind === 'image') return row.simulated ? null : imageConsoleOf(row.model_label);
  return videoModelOf(row)?.consoleUrl ?? null;
}

/** 结束之后，留在记录里的原因不算。 */
export const stallOf = ({
  status,
  stall,
}: Pick<Selectable<Database['jobs']>, 'status' | 'stall'>) =>
  ACTIVE_STATUSES.includes(status) ? stall : null;

/** 自己部署的机器，交出去之后没有进展，或者还没有答应取消。不收钱，所以人随时能结束。 */
const canEnd = (row: Selectable<Database['jobs']>) =>
  row.status === 'submitted' &&
  videoModelOf(row)?.free === true &&
  (row.stall !== null || row.cancel_requested_at !== null || isStuck(row));

const isWaitingForPrompt = (row: Selectable<Database['jobs']>) =>
  row.status === 'queued' && row.prompt_job_id !== null && row.final_input === null;

const whereToFindId = (row: Selectable<Database['jobs']>) => {
  const model = row.kind === 'video' || row.kind === 'sound' ? videoModelOf(row) : undefined;
  return model ? modeOf(model, row.video_mode).whereToFindId : '';
};

/** 还没有提交的都能取消。提交之后要看供应商有没有取消接口。 */
/** 供应商太忙，试了几次都没有收，停下等人决定。 */
export const isBusy = (row: Pick<Selectable<Database['jobs']>, 'status' | 'busy_refusals'>) =>
  row.status === 'unknown' && row.busy_refusals > 0;

const canCancel = (row: Selectable<Database['jobs']>) =>
  row.status === 'queued' ||
  (row.status === 'submitted' &&
    row.cancel_requested_at === null &&
    videoModelOf(row)?.canCancel === true);

function shotNumbersOf({ kind, input, shot_number }: Selectable<Database['jobs']>): number[] {
  if (kind === 'video') return (input as VideoInput).snapshot.shots.map(({ number }) => number);
  return shot_number === null ? [] : [shot_number];
}

function textOf({ kind, input }: { kind: Job['kind']; input: object }): string {
  if (kind === 'speech' || kind === 'voice_sample') return (input as SpeechInput).text;
  if (kind === 'breakdown' || kind === 'image' || kind === 'image_prompt' || kind === 'sound') {
    return (input as Pick<BreakdownInput, 'title'>).title;
  }
  return '';
}

/** 实际要用的内容。还在等提示词，或者提示词没有整理成的，没有。 */
export const imageInputOf = ({
  prompt_job_id,
  input,
  final_input,
}: Pick<Selectable<Database['jobs']>, 'prompt_job_id' | 'input' | 'final_input'>) =>
  (prompt_job_id ? final_input : input) as ImageInput | null;

/** 空景和开场图在哪一场，开场图是哪个镜头的。 */
const stageOf = (row: {
  scene_id: string | null;
  opening_shot_id: string | null;
  opening_scene_id: string | null;
  input: object;
}): Job['stage'] => {
  const sceneId = row.scene_id ?? row.opening_scene_id;
  const side = (row.input as Partial<ImageInput>).plate?.side ?? null;
  return sceneId ? { sceneId, shotId: row.opening_shot_id, side } : null;
};

/** 图片和提示词是为哪个造型或地点做的。 */
export const referenceOf = ({
  look_id,
  location_id,
}: Pick<Selectable<Database['jobs']>, 'look_id' | 'location_id'>): Job['reference'] =>
  look_id
    ? { kind: 'look', id: look_id }
    : location_id
      ? { kind: 'location', id: location_id }
      : null;

async function readResults(
  db: Kysely<Database>,
  jobIds: string[],
): Promise<Map<string, JobResult>> {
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
