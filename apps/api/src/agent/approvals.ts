import type { AgentApprovalsTable, Database } from '@green-fruit/db';
import { readBudget, readJobs, readPaid, recordEvents } from '@green-fruit/jobs';
import { describeSheet, type ImageInput } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  type Approval,
  type ApprovalList,
  type ApprovalSummary,
  agentName,
  type approveSchema,
  type BatchQuote,
  batchQuoteSchema,
  CONFIRM_REASON_LABELS,
  type CurrentUser,
  type HeldJobs,
  type ImageGeneration,
  type ImageSubmission,
  type ImageTarget,
  type Job,
  type PictureSubmission,
  PLATE_SIDE_LABELS,
  type Proposal,
  type Proposed,
  proposalSchema,
  type Reference,
  type ReferenceKind,
  type SoundItem,
  type SoundQuote,
  soundName,
  soundQuoteSchema,
  soundStateLabel,
  spentCents,
} from '@green-fruit/shared';
import { type Kysely, type Selectable, sql } from 'kysely';
import type { z } from 'zod';
import { anyOf } from '../any-of.ts';
import { planBatch } from '../batches.ts';
import { readConsistently } from '../consistent-read.ts';
import { ApiError } from '../errors.ts';
import { fingerprintOf } from '../freshness.ts';
import { readHeldJobs } from '../held-jobs.ts';
import { readImageContext, readImageGeneration } from '../image-generation.ts';
import { findReference } from '../routes/settings.ts';
import { describePictureChanges, keyOfItem, planPictures } from '../scene-pictures.ts';
import { planSounds } from '../sounds.ts';
import { addAllowance, lockWork, readAllowance, whyNotCovered } from './allowances.ts';
import {
  describeWhat,
  type Entry,
  imageEntry,
  isFreeApproval,
  jobEntry,
  pictureEntry,
  type RehearsedJob,
  readRehearsed,
  shotEntries,
  shotsLabel,
  soundEntries,
  yuan,
} from './approval-items.ts';
import type { Call } from './call.ts';
import { callAs } from './gate.ts';
import type { OneTransaction } from './one-transaction.ts';

/** 提出来时每一段是什么样，之后变了才说得出变了什么。 */
interface SeenSegment {
  segmentId: string;
  name: string;
  cents: number;
  modelLabel: string;
  seconds: number;
  /** 画面、台词和定稿的指纹。 */
  content: string;
  /** 真的花钱的配音有几句。以前提的没有记。 */
  realLines?: number;
  /** 照着第几版白模拍，不带的为 null。以前提的没有记。 */
  previz?: number | null;
  /** 从哪张开场图开始，那时候对不对得上。不是这样拍的为 null，以前提的没有记。 */
  opening?: NonNullable<BatchQuote['items'][number]['video']>['opening'];
}
/** 提出来时看到的，读的时候照着它核对现在变了没有。 */
type Seen =
  | { kind: 'shots'; options: z.output<typeof batchQuoteSchema>; segments: SeenSegment[] }
  | {
      kind: 'sounds';
      options: z.output<typeof soundQuoteSchema>;
      items: { kind: SoundItem['kind']; id: string; name: string }[];
    }
  | {
      kind: 'image';
      reference: { kind: ReferenceKind; id: string };
      target: ImageTarget;
      name: string;
      count: number;
      cents: number;
      /** 照着写提示词的描述、外貌和画风的指纹。 */
      content: string;
      /** 用哪张底图，写给人看的。地点没有，以前提的没有记。 */
      sheet?: string | undefined;
    }
  | {
      kind: 'pictures';
      sceneId: string;
      /** key 是哪一面或者哪个镜头，basis 是那时候的样子。 */
      items: { key: string; fingerprint: string; name: string; basis: object | null }[];
    }
  | { kind: 'job'; jobId: string; name: string; state: string }
  | { kind: 'held'; workId: string; jobIds: string[] };
/** 批准之后原样发出去的一个请求，和主人自己点付费按钮时网页发的一样。 */
interface ApprovedRequest {
  url: string;
  body: Record<string, unknown>;
  seen: Seen;
}

/** 是谁提的：哪一步，哪一家。 */
export interface Proposer {
  user: CurrentUser;
  activityId: string;
  client: string;
}
type Row = Omit<Selectable<AgentApprovalsTable>, 'details' | 'decided_by'>;
type NamedRow = Row & {
  work_name: string;
  archived_at: Date | null;
  client: string;
  quote: string;
  decided_name: string | null;
};

const RECENT_SHOWN = 20;
const IS_OPEN = sql<boolean>`approval.status = 'pending' and approval.expires_at > now()`;
/** 等别处的写入最多等这么久，等不到就当作没有批准，主人再点一次就行。 */
const LOCK_TIMEOUT = sql`set local lock_timeout = '10s'`;

const INVALID = (message: string) => new ApiError(400, 'invalid_input', message);
const NOT_READY = (message: string) => new ApiError(409, 'not_ready', message);
/** 这一份不能再批准了，要写明为什么。事务撤销之后才写。 */
class OutdatedError extends Error {}

export type ApprovalService = ReturnType<typeof createApprovals>;

/**
 * agent 要做真实的事，先提一份，主人在网页上批准。
 *
 * 批准就是在一个事务里，用主人自己点付费按钮时的那几个接口，把提出来时写定的请求原样发一遍，再记下“批准了”：
 * 报价对不对得上、预算够不够、有没有提交过，都由那些接口核对，这里不另写一份。所以没收到回答、断电、两个窗口
 * 同时点，都只提交一次；有一样对不上，一样都不提交。
 */
export function createApprovals({
  call,
  transaction,
  runtime,
  appOrigin,
}: {
  /** 只在进程里用的那一份接口。 */
  call: Call;
  transaction: OneTransaction;
  runtime: ModelRuntime;
  appOrigin: string;
}) {
  const { db } = transaction;

  // ---- 提 ----

  /** 只能在 agent 的一步里调用，那一步整个是一个事务。 */
  async function propose(proposer: Proposer, input: Proposal): Promise<Proposed> {
    const proposal = proposalSchema.parse(input);
    const { workId, requests, toEntries } = await prepare(proposal);
    // 额度还剩多少，要在别人花不了的时候看。
    await lockWork(db, workId);
    const id = crypto.randomUUID();
    const row = {
      ...{ id, work_id: workId, activity_id: proposer.activityId, kind: proposal.kind },
      requests: JSON.stringify(requests),
    };
    // 真的做一遍再撤销：价格、提示词和用到的定稿都从建出来的任务里读，所以主人看到的就是会提交的；现在就做不成
    // 的，例如预算不够，这时就告诉 agent，不让主人白点。
    const jobs = await transaction.rehearse(async () => {
      await db
        .insertInto('agent_approvals')
        .values({
          ...row,
          ...{ targets: ['rehearsal'], items: '[]', details: '[]', cents: 0, fingerprint: '' },
        })
        .execute();
      const { skipped } = await callAs({ kind: 'approval', approvalId: id, ...proposer }, () =>
        send(requests),
      );
      if (skipped[0]) throw NOT_READY(skipped[0]);
      // 收不收费也照建出来的任务认，不听提的人说。
      if (proposal.kind === 'submit' && (await readPaid(db, { approvalId: id })).length === 0) {
        throw INVALID('都不收费，不用主人批准，直接用 generate 提交');
      }
      return readRehearsed(db, id);
    });
    const entries = toEntries(jobs);
    const items = entries.map(([item]) => item);
    const targets = requests.flatMap(targetsOf);
    const replaced = await db
      .updateTable('agent_approvals')
      .set({
        status: 'withdrawn',
        reason: '里面有的重新提了一份',
        decided_at: sql<Date>`now()`,
      })
      .where('work_id', '=', workId)
      .where('status', '=', 'pending')
      .where(sql<boolean>`targets && ${targets}::text[]`)
      .returning(['kind', 'items', sql<boolean>`expires_at > now()`.as('is_fresh')])
      .execute();
    await db
      .insertInto('agent_approvals')
      .values({
        ...row,
        targets,
        items: JSON.stringify(items),
        details: JSON.stringify(entries.map(([, details]) => details)),
        cents: items.reduce((sum, { simulated, cents }) => sum + (simulated ? 0 : cents), 0),
        fingerprint: fingerprintOf([requests, items]),
      })
      .execute();
    const allowance = proposal.kind === 'submit' ? await readAllowance(db, workId) : null;
    const saved = await find(id);
    const isRepeat = allowance !== null && (await findRepeats(saved)).length > 0;
    const why = isRepeat
      ? '恢复备份之前提过一样的，可能已经花过钱，要主人先核对'
      : allowance && whyNotCovered(allowance, items, saved.cents);
    if (allowance && !why) {
      const { granted_by: decidedBy } = await db
        .selectFrom('agent_allowances')
        .select('granted_by')
        .where('id', '=', allowance.id)
        .executeTakeFirstOrThrow();
      await execute(saved, proposer.user, { decidedBy, allowanceId: allowance.id }).catch(
        (error) => {
          if (!(error instanceof OutdatedError)) throw error;
          // 刚报完价，主人正好改了内容。整一步都撤销，什么都没有花。
          throw new ApiError(409, 'quote_changed', `${error.message}。内容刚刚变了，请重新报价`);
        },
      );
    }
    return {
      approval: await read(id),
      allowance: await readAllowance(db, workId),
      why,
      url: `${appOrigin}/approvals/${id}`,
      replaced: replaced
        .filter(({ is_fresh }) => is_fresh)
        .map((one) => describeWhat(one.kind, one.items)),
    };
  }

  interface Prepared {
    workId: string;
    requests: ApprovedRequest[];
    /** 试做之后，照着建出来的任务写给人看的每一项。 */
    toEntries: (jobs: readonly RehearsedJob[]) => Entry[];
  }

  async function prepare(proposal: z.output<typeof proposalSchema>): Promise<Prepared> {
    switch (proposal.kind) {
      case 'submit':
        return prepareSubmission(proposal);
      case 'cancel':
        return prepareJobs(proposal.jobIds);
      case 'resume':
        return prepareHeld(proposal.workId);
    }
  }

  async function prepareSubmission({
    shots,
    sounds,
    images,
    pictures,
  }: Extract<z.output<typeof proposalSchema>, { kind: 'submit' }>): Promise<Prepared> {
    const parts: Prepared[] = [];
    // 镜头在前：它锁的东西多，先后要和别处一样，见 lockContent。
    if (shots) parts.push(await prepareShots(shots));
    if (sounds) parts.push(await prepareSounds(sounds));
    for (const image of images) parts.push(await prepareImage(image));
    for (const own of pictures) parts.push(await preparePictures(own));
    const [first] = parts;
    if (!first) throw INVALID('请写明给哪些镜头、造型或地点做');
    if (parts.some(({ workId }) => workId !== first.workId)) {
      throw INVALID('一份里只能是同一部作品的');
    }
    if (new Set(images.map(({ kind, id }) => `${kind}:${id}`)).size < images.length) {
      throw INVALID('同一个造型或地点写了两次');
    }
    return {
      workId: first.workId,
      requests: parts.flatMap(({ requests }) => requests),
      toEntries: (jobs) => parts.flatMap(({ toEntries }) => toEntries(jobs)),
    };
  }

  async function prepareShots(input: z.output<typeof batchQuoteSchema>): Promise<Prepared> {
    const first = await call<BatchQuote>('POST', '/api/batches/quote', input);
    const included = first.items.filter((item) => item.included);
    if (included.length === 0) {
      const [blocked] = first.blocked;
      const why = blocked
        ? `${shotsLabel(blocked.shots)}：${blocked.reasons.map(({ text }) => text).join('，')}`
        : '都已经有了';
      throw NOT_READY(`没有能做的。${why}`);
    }
    // 只写定这几段：之后别的镜头加了、改了，不影响主人批准这几段。
    const options = {
      ...input,
      scope: { kind: 'segments' as const, ids: included.map(({ segmentId }) => segmentId) },
      exclude: [],
    };
    const quote = await call<BatchQuote>('POST', '/api/batches/quote', options);
    const requestId = crypto.randomUUID();
    const { fills_sound_since: since } = await db
      .selectFrom('works')
      .select('fills_sound_since')
      .where('id', '=', quote.workId)
      .executeTakeFirstOrThrow();
    return {
      workId: quote.workId,
      requests: [
        {
          url: '/api/batches',
          body: { ...options, requestId, fingerprint: quote.fingerprint },
          seen: { kind: 'shots', options, segments: toSegments(quote) },
        },
      ],
      toEntries: (jobs) =>
        shotEntries(
          quote,
          jobs.filter((job) => job.request_id === requestId),
          { fillsSound: since !== null },
        ),
    };
  }

  /** 和镜头一样，只写定现在能做的这几段和这几个地点。 */
  async function prepareSounds(input: z.output<typeof soundQuoteSchema>): Promise<Prepared> {
    const first = await call<SoundQuote>('POST', '/api/sounds/quote', input);
    const wanted = first.items.filter(({ included }) => included);
    if (wanted.length === 0) {
      const stuck = first.items.find(({ problem }) => problem);
      const why = first.problem ?? (stuck ? `${soundName(stuck)}：${stuck.problem}` : '都已经有了');
      throw NOT_READY(`${input.voices ? '没有能重说的' : '没有能补的'}。${why}`);
    }
    const rows = await db
      .selectFrom('shots')
      .select('segment_id')
      .distinct()
      .where('id', '=', anyOf(wanted.flatMap(({ shots }) => shots.map(({ id }) => id))))
      .execute();
    const scope = { kind: 'segments' as const, ids: rows.map((row) => row.segment_id) };
    const wider = await call<SoundQuote>('POST', '/api/sounds/quote', { ...input, scope });
    const isWanted = new Set(wanted.map(({ id }) => id));
    const exclude = wider.items.flatMap(({ id }) => (isWanted.has(id) ? [] : [id]));
    const options = { ...input, scope, exclude };
    const quote = await call<SoundQuote>('POST', '/api/sounds/quote', options);
    const requestId = crypto.randomUUID();
    return {
      workId: quote.workId,
      requests: [
        {
          url: '/api/sounds',
          body: { ...options, requestId, fingerprint: quote.fingerprint },
          seen: {
            ...{ kind: 'sounds', options },
            items: wanted.map((item) => ({ kind: item.kind, id: item.id, name: soundName(item) })),
          },
        },
      ],
      toEntries: (jobs) =>
        soundEntries(
          quote,
          jobs.filter((job) => job.request_id === requestId),
        ),
    };
  }

  async function prepareImage({
    kind,
    id,
    count,
  }: {
    kind: ReferenceKind;
    id: string;
    count: number;
  }): Promise<Prepared> {
    const url = `/api/${kind === 'look' ? 'looks' : 'locations'}/${id}`;
    const state = await call<ImageGeneration>('GET', `${url}/image-generation`);
    const { target, problem, fingerprint } = targetOf(state, kind);
    if (problem) throw NOT_READY(problem);
    const reference = await findReference(db, kind, id);
    const requestId = crypto.randomUUID();
    const body: ImageSubmission = {
      ...{ requestId, fingerprint, target, count },
      ...{ manual: null, revise: null },
      scenario: 'success',
    };
    const cents = targetOf(state, kind).cents * count;
    return {
      workId: reference.work.id,
      requests: [
        {
          url: `${url}/generated-images`,
          body,
          seen: {
            ...{ kind: 'image', reference: { kind, id }, target, count, cents },
            name: nameOfReference(reference),
            content: fingerprintOf((await readImageContext(db, runtime, reference)).basis),
            sheet: sheetText(state, kind),
          },
        },
      ],
      toEntries: (jobs) => [
        imageEntry(
          {
            ...{ kind, id, target },
            where: state.model.where,
            uploadNote: state.model.uploadNote,
          },
          jobs.filter((job) => job.request_id === requestId),
        ),
      ],
    };
  }

  async function preparePictures({
    sceneId,
    items,
    count,
    note,
    peopleCount,
  }: Extract<
    z.output<typeof proposalSchema>,
    { kind: 'submit' }
  >['pictures'][number]): Promise<Prepared> {
    const plan = await readConsistently(db, (snapshot) => planPictures(snapshot, runtime, sceneId));
    const { plates, openings, model } = plan.view;
    const wanted = items.map((item) => {
      const key = keyOfItem(item);
      const slot =
        item.kind === 'plate'
          ? plates.find(({ side }) => side === item.side)
          : openings.find(({ shotId }) => shotId === item.shotId);
      const number = plan.stage.infos.find(({ shotId }) => shotId === key)?.number;
      const name =
        item.kind === 'plate'
          ? `${plan.stage.label} 的${PLATE_SIDE_LABELS[item.side]}空景`
          : `镜头 ${number} 的开场图`;
      if (!slot) throw new ApiError(404, 'not_found', '有一个镜头不在这一场里');
      if (slot.problem) throw NOT_READY(`${name}现在不能出：${slot.problem}`);
      return { item, key, name, fingerprint: slot.fingerprint, basis: plan.now.get(key) ?? null };
    });
    const requestId = crypto.randomUUID();
    const body: PictureSubmission = {
      ...{ requestId, count, note, peopleCount, reviseJobId: null },
      items: wanted.map(({ item, fingerprint }) => ({ ...item, fingerprint })),
    };
    return {
      workId: plan.view.workId,
      requests: [
        {
          url: `/api/scenes/${sceneId}/pictures`,
          body,
          seen: {
            ...{ kind: 'pictures', sceneId },
            items: wanted.map(({ item: _, ...one }) => one),
          },
        },
      ],
      toEntries: (jobs) =>
        wanted.map(({ item }) =>
          pictureEntry(
            { sceneId, where: model?.where ?? null },
            jobs.filter(
              (job) =>
                job.request_id === requestId &&
                (item.kind === 'plate'
                  ? (job.input as ImageInput).plate?.side === item.side
                  : job.opening_shot_id === item.shotId),
            ),
          ),
        ),
    };
  }

  async function prepareJobs(jobIds: readonly string[]): Promise<Prepared> {
    const jobs = await readJobsInOrder(db, [...new Set(jobIds)]);
    const [first] = jobs;
    if (!first) throw INVALID('请写明是哪几个任务');
    if (jobs.some(({ workId }) => workId !== first.workId)) {
      throw INVALID('一份里只能是同一部作品的');
    }
    if ((await readPaid(db, { ids: jobs.map(({ id }) => id) })).length === 0) {
      throw INVALID('都不收费，不用主人批准，直接用 change_jobs 取消');
    }
    for (const job of jobs) {
      if (!job.canCancel) {
        throw NOT_READY('已经交给供应商的不能取消，做完会照常扣费');
      }
    }
    return {
      workId: first.workId,
      requests: jobs.map((job) => ({
        url: `/api/jobs/${job.id}/cancel`,
        body: {},
        seen: { kind: 'job', jobId: job.id, name: nameOfJob(job), state: stateOf(job) },
      })),
      toEntries: () =>
        jobs.map((job) =>
          jobEntry(job, {
            how: job.costCents > 0 ? `取消，退回占用的 ${yuan(job.costCents)}` : '取消',
            cents: 0,
          }),
        ),
    };
  }

  async function prepareHeld(workId: string): Promise<Prepared> {
    const held = await call<HeldJobs>('GET', `/api/works/${workId}/held-jobs`);
    if (!held.fingerprint) {
      throw NOT_READY(
        held.jobs.length > 0
          ? '停下的几个充值之后会自己接着交，或者镜头已经删掉、只能取消，没有要主人确认的'
          : '没有因为余额不足停下的任务',
      );
    }
    const asked = held.jobs.filter(
      ({ reasons, deletedNumbers }) => reasons.length > 0 && deletedNumbers.length === 0,
    );
    const jobs = await readJobsInOrder(
      db,
      asked.map(({ id }) => id),
    );
    return {
      workId,
      requests: [
        {
          url: `/api/works/${workId}/held-jobs/confirm`,
          body: { fingerprint: held.fingerprint },
          seen: { kind: 'held', workId, jobIds: jobs.map(({ id }) => id) },
        },
      ],
      toEntries: () =>
        jobs.flatMap((job, index) => {
          const one = asked[index];
          if (!one) return [];
          return [
            jobEntry(job, {
              how: '照提交时的内容接着交',
              cents: one.cents,
              warnings: [
                `余额不足停下之后，${one.reasons.map((reason) => CONFIRM_REASON_LABELS[reason]).join('，')}`,
              ],
            }),
          ];
        }),
    };
  }

  // ---- 照着做 ----

  /** 一个一个发出去。取消时已经轮到、交出去了的跳过，别的都要做成。 */
  async function send(requests: readonly ApprovedRequest[]): Promise<{ skipped: string[] }> {
    const skipped: string[] = [];
    for (const { url, body, seen } of requests) {
      if (seen.kind !== 'job') {
        await call('POST', url, body);
        continue;
      }
      await db
        .selectFrom('jobs')
        .select('id')
        .where('id', '=', seen.jobId)
        .forNoKeyUpdate()
        .execute();
      try {
        await call('POST', url, body);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status >= 500) throw error;
        skipped.push(`${seen.name}：${error.message}`);
      }
    }
    return { skipped };
  }

  /** 照着写定的请求提交，记下批准了。作品和这一份都已经锁住。 */
  async function execute(
    row: NamedRow,
    /** 用谁的账号提交。 */
    user: CurrentUser,
    { decidedBy, allowanceId = null }: { decidedBy: string; allowanceId?: string | null },
  ) {
    const { id, activity_id: activityId, client } = row;
    const requests = row.requests as ApprovedRequest[];
    const caller = { kind: 'approval', approvalId: id, activityId, client, user } as const;
    const { skipped } = await callAs(caller, () => send(requests)).catch((error) => {
      throw isOutdated(error) ? new OutdatedError(error.message, { cause: error }) : error;
    });
    if (skipped.length === requests.length) throw new OutdatedError(skipped.join('；'));
    const made = await readRehearsed(db, id);
    const cents = made.reduce((sum, job) => sum + (job.simulated ? 0 : job.estimated_cents), 0);
    if (row.kind === 'submit' && cents !== row.cents) {
      throw new OutdatedError(`价格从 ${yuan(row.cents)}变成 ${yuan(cents)}`);
    }
    await recordApproval(row, decidedBy, allowanceId !== null);
    await db
      .updateTable('agent_approvals')
      .set({
        status: 'approved',
        decided_by: decidedBy,
        decided_at: sql<Date>`now()`,
        allowance_id: allowanceId,
        reason: skipped.length > 0 ? `有的已经交出去，没有取消到：${skipped.join('；')}` : '',
      })
      .where('id', '=', id)
      .execute();
  }

  /** 主人点了批准。提交好了，或者一样都没有提交。重复点返回第一次的结果。 */
  async function approve(
    id: string,
    user: CurrentUser,
    { fingerprint, grant }: z.output<typeof approveSchema>,
  ): Promise<Approval> {
    const { work_id: workId } = await find(id);
    try {
      await transaction.run(async () => {
        await LOCK_TIMEOUT.execute(db);
        // 和提交任务一样先锁作品，所以同一部作品的批准、提交和改预算上限，一个一个来。
        await lockWork(db, workId);
        await db
          .selectFrom('agent_approvals')
          .select('id')
          .where('id', '=', id)
          .forUpdate()
          .execute();
        const row = await find(id);
        if (row.status === 'approved') return;
        requireOpen(row);
        if (row.fingerprint !== fingerprint) {
          throw new ApiError(409, 'quote_changed', '这一页是旧的，没有批准。请刷新再看一遍');
        }
        await execute(row, user, { decidedBy: user.id });
        if (grant) await addAllowance(db, workId, user, grant);
      });
    } catch (error) {
      if (!(error instanceof OutdatedError)) throw error;
      await voidOutdated(id, error.message);
      const latest = await read(id);
      const message = `${latest.reason}。什么都没有提交，也没有花钱。这一份作废了，要做的话请让 agent 重新提`;
      throw new ApiError(409, 'quote_changed', message, { latest });
    }
    return read(id);
  }

  /** 每个任务的记录里都写明是主人批准的、谁提的、因为哪句话。 */
  async function recordApproval(row: NamedRow, userId: string, isFromAllowance: boolean) {
    const { id, work_id: workId, client, quote } = row;
    const jobs = await db
      .selectFrom('jobs')
      .select(['id', 'status'])
      .where((eb) => eb.or([eb('approval_id', '=', id), eb('id', '=', anyOf(jobsOf(row)))]))
      .orderBy('id')
      .execute();
    const because = quote ? `，因为你说：“${quote}”` : '';
    const how = isFromAllowance ? '从给的额度里花的' : '在网页上批准的';
    const message = `${how}，是 ${agentName(client)} 提的${because}`;
    await db.transaction().execute((trx) =>
      recordEvents(
        trx,
        jobs.map((job) => ({ id: job.id, workId, status: job.status, message, userId })),
      ),
    );
  }

  async function voidOutdated(id: string, problem: string) {
    const row = await find(id);
    if (row.status !== 'pending') return;
    const changes = await findChanges(row);
    await db
      .updateTable('agent_approvals')
      .set({
        status: 'void',
        reason: (changes.length > 0 ? changes : [problem]).join('；').slice(0, 1000),
        decided_at: sql<Date>`now()`,
      })
      .where('id', '=', id)
      .where('status', '=', 'pending')
      .execute();
  }

  // ---- 不批准、撤回 ----

  /** 主人不批准。 */
  const decline = (id: string, user: CurrentUser, reason: string) =>
    close(id, { status: 'declined', reason, decided_by: user.id });
  /** agent 撤回自己提的。 */
  const withdraw = (id: string) => close(id, { status: 'withdrawn', reason: '' });

  async function close(
    id: string,
    set: { status: 'declined' | 'withdrawn'; reason: string; decided_by?: string },
  ): Promise<Approval> {
    await db
      .updateTable('agent_approvals')
      .set({ ...set, decided_at: sql<Date>`now()` })
      .where('id', '=', id)
      .where('status', '=', 'pending')
      .execute();
    const latest = await read(id);
    if (latest.status !== set.status) requireOpen(latest, latest);
    return latest;
  }

  // ---- 读 ----

  const query = () =>
    db
      .selectFrom('agent_approvals as approval')
      .innerJoin('works', 'works.id', 'approval.work_id')
      .innerJoin('agent_activities as activity', 'activity.id', 'approval.activity_id')
      .innerJoin('agent_sessions as session', 'session.id', 'activity.session_id')
      .leftJoin('users', 'users.id', 'approval.decided_by')
      // 点开看的提示词那些很长，用到时另外读，见 readDetails。
      .select(['approval.id', 'approval.work_id', 'approval.activity_id', 'approval.kind'])
      .select(['approval.requests', 'approval.targets', 'approval.items', 'approval.cents'])
      .select(['approval.fingerprint', 'approval.status', 'approval.reason'])
      .select('approval.allowance_id')
      .select('approval.maybe_done')
      .select(['approval.decided_at', 'approval.created_at', 'approval.expires_at'])
      .select(['works.name as work_name', 'works.archived_at', 'session.client', 'activity.quote'])
      .select('users.username as decided_name');

  async function find(id: string): Promise<NamedRow> {
    const row = await query().where('approval.id', '=', id).executeTakeFirst();
    if (!row) {
      const message =
        '没有这一份。作品可能已经删掉了，也可能是恢复过备份：在那之后提的、批准过的，恢复之后都看不到。先到供应商的控制台核对有没有花过钱，再决定要不要重新做';
      throw new ApiError(404, 'not_found', message);
    }
    return row;
  }

  async function read(id: string): Promise<Approval> {
    const row = await find(id);
    const summary = toSummary(row);
    const isOpen = row.status === 'pending' && !summary.isExpired;
    const jobs = await db
      .selectFrom('jobs')
      .select(['id', 'status', 'simulated', 'cost_cents'])
      .where('approval_id', '=', id)
      .orderBy('id')
      .execute();
    const { limitCents, spending } = await readBudget(db, row.work_id);
    const released = isOpen ? await readReleased(row) : 0;
    const wanted = isOpen ? row.cents - released : 0;
    const requests = row.requests as ApprovedRequest[];
    const batch = requests.find(({ seen }) => seen.kind === 'shots');
    return {
      ...summary,
      items: row.items,
      fingerprint: row.fingerprint,
      changes: isOpen ? await findChanges(row) : [],
      mayRepeat: isOpen ? await findRepeats(row) : [],
      limitCents,
      leftCents: limitCents === null ? null : limitCents - spentCents(spending.real) - wanted,
      batchId: batch ? String(batch.body.requestId) : null,
      jobs: jobs.map(({ id: jobId, status, simulated, cost_cents }) => ({
        ...{ id: jobId, status, simulated },
        costCents: cost_cents,
      })),
    };
  }

  /** 恢复备份时作废的里面，和这一份有一样的，主人之后又没有批准过。取消不花钱，不用提醒。 */
  async function findRepeats({ id, kind, targets, work_id }: Row): Promise<Approval['mayRepeat']> {
    if (kind === 'cancel') return [];
    const rows = await db
      .selectFrom('agent_approvals as old')
      .select(['old.id', 'old.kind', 'old.items', 'old.created_at'])
      .where('old.work_id', '=', work_id)
      .where('old.maybe_done', '=', true)
      .where('old.kind', '<>', 'cancel')
      .where('old.id', '<>', id)
      .where(
        sql<boolean>`exists (
          select from unnest(old.targets) as target where target = any(${targets}::text[])
            and not exists (
              select from agent_approvals as later where later.status = 'approved'
                and later.decided_at > old.decided_at and target = any(later.targets)
            )
        )`,
      )
      .orderBy('old.created_at')
      .execute();
    return rows.map((old) => ({
      id: old.id,
      what: describeWhat(old.kind, old.items),
      createdAt: old.created_at.toISOString(),
    }));
  }

  /** 接着交和取消的，现在就占着的那一份会先放开。 */
  async function readReleased(row: Row): Promise<number> {
    if (row.kind !== 'resume' && row.kind !== 'cancel') return 0;
    const { cents } = await db
      .selectFrom('jobs')
      .select(sql<number>`coalesce(sum(cost_cents), 0)::float8`.as('cents'))
      .where('id', '=', anyOf(jobsOf(row)))
      .where('simulated', '=', false)
      .executeTakeFirstOrThrow();
    return cents;
  }

  async function readDetails(id: string) {
    const { details } = await db
      .selectFrom('agent_approvals')
      .select('details')
      .where('id', '=', id)
      .executeTakeFirstOrThrow(() => new ApiError(404, 'not_found', '没有这一份'));
    return details;
  }

  /** 还能批准的，先提的在前。 */
  async function readPending(): Promise<ApprovalSummary[]> {
    const rows = await query()
      .where(IS_OPEN)
      .where('works.archived_at', 'is', null)
      .orderBy('approval.created_at')
      .execute();
    return rows.map(toSummary);
  }

  async function list(workId: string | undefined): Promise<ApprovalList> {
    const own = () =>
      query().$if(workId !== undefined, (inner) =>
        inner.where('approval.work_id', '=', workId as string),
      );
    const pending = await own()
      .where(IS_OPEN)
      .where('works.archived_at', 'is', null)
      .orderBy('approval.created_at')
      .execute();
    const recent = await own()
      .where(sql<boolean>`not (${IS_OPEN})`)
      .orderBy(sql`coalesce(approval.decided_at, approval.expires_at)`, 'desc')
      .limit(RECENT_SHOWN)
      .execute();
    return { pending: pending.map(toSummary), recent: recent.map(toSummary) };
  }

  // ---- 变了没有 ----

  /** 提出来之后变了什么。改回原来的样子就又能批准，所以只在主人点了之后才写成作废。 */
  async function findChanges(row: Row): Promise<string[]> {
    const changes: string[] = [];
    for (const { body, seen } of row.requests as ApprovedRequest[]) {
      changes.push(
        ...(await changesOf(seen, body).catch((error) => {
          // 例如镜头已经删掉了。
          if (error instanceof ApiError && error.status < 500) return [error.message];
          throw error;
        })),
      );
    }
    // 取消时有的已经轮到、交出去了，别的照样能取消。
    return row.kind === 'cancel' && changes.length < jobsOf(row).length ? [] : changes;
  }

  /** 镜头删掉了，或者和别的合成一段、拆开了，原来的那一段就没有了。 */
  async function describeMissing(segments: readonly SeenSegment[]): Promise<string[]> {
    const rows = await db
      .selectFrom('segments')
      .select(['id', 'retired_shots'])
      .where('id', '=', anyOf(segments.map(({ segmentId }) => segmentId)))
      .execute();
    const found = new Map(rows.map((row) => [row.id, row]));
    return segments.flatMap(({ segmentId, name }) => {
      const row = found.get(segmentId);
      if (!row) return [`${name}：已经删掉了`];
      return row.retired_shots ? [`${name}：和别的镜头合成一段，或者拆开了`] : [];
    });
  }

  async function changesOf(seen: Seen, body: ApprovedRequest['body']): Promise<string[]> {
    const fingerprint = String(body.fingerprint);
    switch (seen.kind) {
      case 'shots': {
        const missing = await describeMissing(seen.segments);
        if (missing.length > 0) return missing;
        const options = batchQuoteSchema.parse(seen.options);
        const { quote } = await readConsistently(db, (snapshot) =>
          planBatch(snapshot, runtime, options),
        );
        return quote.fingerprint === fingerprint ? [] : describeShotChanges(seen.segments, quote);
      }
      case 'sounds': {
        const options = soundQuoteSchema.parse(seen.options);
        const { quote } = await readConsistently(db, (snapshot) =>
          planSounds(snapshot, runtime, options),
        );
        if (quote.fingerprint === fingerprint) return [];
        const now = new Map(quote.items.map((item) => [item.id, item]));
        const stuck = seen.items.flatMap(({ id, name }) => {
          const item = now.get(id);
          if (!item) return [`${name}：已经没有了，或者镜头分过、合过`];
          if (item.included) return [];
          return [`${name}：${item.problem || soundStateLabel(item)}`];
        });
        if (quote.problem) return [quote.problem];
        return stuck.length > 0 ? stuck : ['换过候选，或者写的声音、标准音、参考图改过'];
      }
      case 'image': {
        const { kind, id } = seen.reference;
        const { state, basis } = await readConsistently(db, async (snapshot) => {
          const reference = await findReference(snapshot, kind, id);
          const context = await readImageContext(snapshot, runtime, reference);
          const generation = await readImageGeneration(snapshot, runtime, reference);
          return { state: generation, basis: context.basis };
        });
        const now = targetOf(state, kind);
        const cents = now.cents * seen.count;
        if (now.problem) return [`${seen.name}：现在不能出图，${now.problem}`];
        if (fingerprintOf(basis) !== seen.content) {
          return [`${seen.name}：描述、外貌或画风改过`];
        }
        const sheet = sheetText(state, kind);
        if (seen.sheet && sheet && sheet !== seen.sheet) {
          return [`${seen.name}：底图从“${seen.sheet}”换成“${sheet}”`];
        }
        if (cents !== seen.cents) {
          return [`${seen.name}：出图要的钱从 ${yuan(seen.cents)}变成 ${yuan(cents)}`];
        }
        // 那时底图还跟着请求一起发，现在的接口不认，地点的也要重新提。
        if ('sheet' in body) return [`${seen.name}：是更新之前提的，出图的做法改过了`];
        return now.fingerprint === fingerprint
          ? []
          : [`${seen.name}：图片模型或参考图改过，或者刚刚又出过图`];
      }
      case 'pictures': {
        const { view, now } = await readConsistently(db, (snapshot) =>
          planPictures(snapshot, runtime, seen.sceneId),
        );
        return seen.items.flatMap((item) => {
          const slot =
            view.plates.find(({ side }) => side === item.key) ??
            view.openings.find(({ shotId }) => shotId === item.key);
          if (!slot) return [`${item.name}：镜头已经不在这一场里`];
          if (slot.problem) return [`${item.name}：现在不能出，${slot.problem}`];
          if (slot.fingerprint === item.fingerprint) return [];
          const changes = describePictureChanges(item.basis, now.get(item.key) ?? null);
          return [
            `${item.name}：${changes.length > 0 ? changes.join('、') : '动作、画风或图片机器改过，或者刚刚又出过图'}`,
          ];
        });
      }
      case 'job': {
        const [job] = await readJobs(db, { id: seen.jobId });
        return job && stateOf(job) === seen.state ? [] : [`${seen.name}：任务已经变了`];
      }
      case 'held': {
        const { held } = await readConsistently(db, (snapshot) =>
          readHeldJobs(snapshot, seen.workId),
        );
        return held.fingerprint === fingerprint ? [] : ['停下的任务、内容或者价格变了'];
      }
    }
  }

  return {
    readAllowance: (workId: string) => readAllowance(db, workId),
    propose,
    approve,
    decline,
    withdraw,
    read,
    readDetails,
    readPending,
    list,
  };
}

/** 内容、价格或者状态和提出来时不一样，再点也没有用。预算不够的，主人改了上限就能再点；服务出错的，可以再试。 */
const isOutdated = (error: unknown): error is ApiError =>
  error instanceof ApiError &&
  error.status < 500 &&
  // 取回来就又能批准，不算作废。
  error.code !== 'work_archived' &&
  error.code !== 'over_budget' &&
  error.code !== 'no_budget';

const CLOSED: Record<ApprovalSummary['status'], string> = {
  pending: '过了 24 小时没有批准，已经作废',
  approved: '已经批准过了',
  declined: '已经写了不批准',
  withdrawn: 'agent 已经撤回了',
  void: '已经作废了',
};
function requireOpen(
  one: { status: ApprovalSummary['status']; expires_at?: Date },
  latest?: Approval,
) {
  const isExpired = latest?.isExpired ?? (one.expires_at && one.expires_at <= new Date());
  if (one.status === 'pending' && !isExpired) return;
  const message = `${CLOSED[one.status]}，没有再做什么`;
  throw new ApiError(409, 'not_ready', message, latest ? { latest } : {});
}

function toSummary(row: NamedRow): ApprovalSummary {
  return {
    id: row.id,
    work: { id: row.work_id, name: row.work_name },
    isArchived: row.archived_at !== null,
    agent: agentName(row.client),
    quote: row.quote,
    kind: row.kind,
    what: describeWhat(row.kind, row.items),
    cents: row.cents,
    free: isFreeApproval(row.kind, row.items),
    status: row.status,
    isExpired: row.status === 'pending' && row.expires_at <= new Date(),
    reason: row.reason,
    fromAllowance: row.allowance_id !== null,
    maybeDone: row.maybe_done,
    decidedBy: row.decided_name,
    decidedAt: row.decided_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  };
}
const jobTarget = (id: string) => `job:${id}`;
/** 再试、接着交和取消的是哪几个任务。 */
const jobsOf = ({ targets }: Pick<Row, 'targets'>) =>
  targets.flatMap((target) => target.split('job:')[1] ?? []);
/** 动的是哪几样，同一样再提一份时前一份作废。 */
function targetsOf({ seen }: ApprovedRequest): string[] {
  switch (seen.kind) {
    case 'shots':
      return seen.segments.map(({ segmentId }) => `segment:${segmentId}`);
    case 'sounds':
      return seen.items.map(({ kind, id }) => `${kind === 'voice' ? 'voice' : 'sound'}:${id}`);
    case 'image':
      return [`${seen.reference.kind}:${seen.reference.id}`];
    case 'pictures':
      return seen.items.map(({ key }) => `picture:${seen.sceneId}:${key}`);
    case 'job':
      return [jobTarget(seen.jobId)];
    case 'held':
      return seen.jobIds.map(jobTarget);
  }
}

async function readJobsInOrder(db: Kysely<Database>, ids: readonly string[]): Promise<Job[]> {
  const jobs = new Map((await readJobs(db, { ids })).map((job) => [job.id, job]));
  return ids.map((id) => {
    const job = jobs.get(id);
    if (!job) throw new ApiError(404, 'not_found', '没有这个任务');
    return job;
  });
}
const nameOfJob = (job: Job) =>
  job.shotNumbers.length > 0
    ? shotsLabel(job.shotNumbers.map((number) => ({ number })))
    : `“${job.text}”`;
/** 主人看到时的样子。又试过一次、又扣过钱的，都会不一样。 */
const stateOf = ({ status, isBusy, costCents, cancelRequested }: Job) =>
  fingerprintOf([status, isBusy, costCents, cancelRequested]);

const nameOfReference = ({ characterName, name }: Pick<Reference, 'characterName' | 'name'>) =>
  `“${[characterName, name].filter(Boolean).join(' · ')}”`;

/** 用哪张底图，是谁选的，例如“女，长外套，长发（你选的）”。 */
function sheetText({ draft }: ImageGeneration, kind: ReferenceKind): string | undefined {
  if (kind !== 'look') return undefined;
  const name = describeSheet(draft.picked ?? draft.sheet).replace('底图：', '');
  return `${name}（${draft.picked ? '你选的' : '自动选的'}）`;
}

/** agent 出的图只有两种：造型的三视图，地点的全景。 */
function targetOf(state: ImageGeneration, kind: ReferenceKind) {
  const target = state.targets.find((one) => one.target === (kind === 'look' ? 'sheet' : 'wide'));
  if (!target) throw NOT_READY('现在不能给它出图');
  return target;
}
const toSegments = (quote: BatchQuote): SeenSegment[] =>
  quote.items
    .filter((item) => item.included)
    .map(({ segmentId, shots, cents, video, speech }) => ({
      ...{ segmentId, cents, name: shotsLabel(shots) },
      modelLabel: video?.modelLabel ?? '',
      seconds: video?.seconds ?? 0,
      content: quote.basis.find((basis) => basis.segmentId === segmentId)?.contentFingerprint ?? '',
      realLines: speech?.real.lines ?? 0,
      previz: video?.previz ?? null,
      opening: video?.opening ?? null,
    }));

/** 有的人的音色在模拟的和真的之间换过。 */
function describeVoices(old: SeenSegment, own: SeenSegment): string | false {
  const more = (own.realLines ?? 0) - (old.realLines ?? own.realLines ?? 0);
  if (more === 0) return false;
  return more > 0
    ? `${own.name}：换了音色，多了 ${more} 句真的配音，会花钱`
    : `${own.name}：换了音色，有 ${-more} 句不再是真的配音`;
}

const describePrevizChange = (old: number | null, now: number | null) =>
  old === null
    ? `加上了白模第 ${now} 版`
    : now === null
      ? '这一次不带白模了'
      : `白模从第 ${old} 版换成第 ${now} 版`;

/** 开场图换过、不用了，或者又对不上了。 */
function describeOpeningChange(
  { name, opening: old }: SeenSegment,
  { opening: now }: SeenSegment,
): string | false {
  if (old === undefined || (!old && !now)) return false;
  if (!old) return `${name}：改成从开场图第 ${now?.number} 张开始拍`;
  if (!now) return `${name}：不从开场图开始拍了`;
  if (old.number !== now.number) {
    return `${name}：开场图从第 ${old.number} 张换成第 ${now.number} 张`;
  }
  const added = now.changes.filter((change) => !old.changes.includes(change));
  if (added.length > 0) return `${name}：舞台又变了，开场图对不上：${added.join('、')}`;
  return old.changes.length !== now.changes.length && `${name}：开场图重新看过`;
}

function describeShotChanges(before: readonly SeenSegment[], quote: BatchQuote): string[] {
  const now = new Map(toSegments(quote).map((segment) => [segment.segmentId, segment]));
  const changes = before.flatMap((old) => {
    const own = now.get(old.segmentId);
    if (!own) {
      const blocked = quote.blocked.find(({ segmentId }) => segmentId === old.segmentId);
      const why = blocked?.reasons.map(({ text }) => text).join('，');
      return [why ? `${old.name}：现在不能做，${why}` : `${old.name}：已经有了，不用再做`];
    }
    return [
      own.modelLabel !== old.modelLabel &&
        `${old.name}：模型从 ${old.modelLabel || '（只做配音）'} 换成 ${own.modelLabel || '（只做配音）'}`,
      own.seconds !== old.seconds && `${old.name}：${old.seconds} 秒变成 ${own.seconds} 秒`,
      describeVoices(old, own),
      own.cents !== old.cents && `${old.name}：${yuan(old.cents)}变成 ${yuan(own.cents)}`,
      old.previz !== undefined &&
        own.previz !== old.previz &&
        `${old.name}：${describePrevizChange(old.previz, own.previz ?? null)}`,
      describeOpeningChange(old, own),
      own.content !== old.content && `${old.name}：画面、台词、定稿或白模改过`,
    ].filter((change) => change !== false);
  });
  return changes.length > 0 ? changes : ['里面的镜头在别处又提交过，或者换过配音、音色、怎么念'];
}
