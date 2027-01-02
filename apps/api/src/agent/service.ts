import type { AgentActivitiesTable, Database } from '@green-fruit/db';
import {
  AGENT_UNDO_DAYS,
  type AgentActivity,
  type AgentOverview,
  type AgentUnfinished,
  type ApprovalSummary,
  agentName,
  type CurrentUser,
  formatAgentData,
  type JobCount,
  type StoppedExports,
  type UndoState,
  type Viewing,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { type Kysely, type Selectable, sql } from 'kysely';
import { readOwner } from '../accounts.ts';
import { ApiError, explainRefusal } from '../errors.ts';
import { readAllowance } from './allowances.ts';
import { yuan } from './approval-items.ts';
import { isAboutArchived } from './archived.ts';
import { callerOf } from './call.ts';
import { cancelWaitingExports, describeStoppedExports, readStoppedExports } from './exports.ts';
import { callAs } from './gate.ts';
import type { OneTransaction } from './one-transaction.ts';
import { TOOLS } from './tools/index.ts';
import { describeProblems } from './tools/problems.ts';
import type { StagedAnswer } from './tools/scripts.ts';
import {
  cut,
  type GivenFile,
  inputOf,
  type Tool,
  type ToolAnswer,
  type ToolContext,
} from './tools/tool.ts';
import { applyUndo, completeUndo, type UndoStep } from './undo.ts';
import { readUnfinished } from './unsent.ts';

/** 连上来的一个 agent。 */
export interface AgentSession {
  id: string;
  client: string;
  staged: { current: StagedAnswer | null };
}

/** 给模型看的回答：说明在前，来自作品的内容单独一段。 */
export interface ToolResult {
  isError: boolean;
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
}

const STOPPED =
  '主人在网页上让你停下了，这一步没有做。不要重试，也不要换别的办法做。已经做好的都还在，提交了的任务会照常做完。';
const STOPPED_NEXT = '告诉主人你停在哪里，等他放开；这时你仍然可以读和回答问题。';
const STOPPED_NOTE =
  '（主人让你停下了，现在只能看，不能改。已经提交的任务照常做完，收费的照常扣费。）';
/** 每个读的工具都写着下一步做什么，作品归档之后都做不了。写在最前面，不让它先去问主人，问完再被拒绝。 */
const ARCHIVED_NOTE =
  '（这部作品已归档，只能看，不能改，也不能生成。下面写的下一步都不要做，也不用问主人选哪个。他说要接着做，再用 save_work 取回来：archived 填 false，owner_words 填他的原话。）';
const whoDoes = ({ jobs, free }: JobCount) => (free === jobs ? '主人自己的机器' : '供应商');
/** 用主人自己机器的不收费，不能说成会扣费。 */
const describeCost = ({ jobs, free, cents }: JobCount, before = '') =>
  free === jobs
    ? '不收费'
    : `${before}${yuan(cents)}${free > 0 ? `，其中 ${free} 个用主人自己的机器，不收费` : ''}`;
/** 停下之后还会花多少，照实告诉主人。 */
function describeUnfinished({ unsent, sent }: AgentUnfinished): string {
  if (unsent.jobs + sent.jobs === 0) return '你提的真实任务都有结果了，不会再花钱。';
  const parts = [
    unsent.jobs > 0 &&
      `${unsent.jobs} 个还没有交给${whoDoes(unsent)}（${describeCost(unsent, '占用 ')}），会照常交${unsent.free < unsent.jobs ? '、照常扣费' : ''}，主人不要的话，可以在网页“agent 在做什么”那里取消`,
    sent.jobs > 0 && `${sent.jobs} 个已经交给${whoDoes(sent)}（${describeCost(sent)}），会做完`,
  ].filter((part) => part !== false);
  return `你提的真实任务里，${parts.join('；')}。把这个也告诉主人。`;
}
const SUMMARY_MAX_LENGTH = 300;
const ACTIVITIES_SHOWN = 50;
/** 等主人那边的写入最多等这么久，等不到就当作没有做成，免得“让它停下”也跟着等。 */
const LOCK_TIMEOUT = sql`set local lock_timeout = '10s'`;

class StoppedError extends Error {}
/** 同一步又来了一次，返回第一次的回答。 */
class RepeatedError extends Error {}

export type AgentService = ReturnType<typeof createAgentService>;

/** 每一步都共享它，停下时独占。行锁不行：共享的行锁后来的也能接着拿，一直有人拿着时，停下永远轮不到。 */
const AGENT_LOCK = 4_100_002;

/** agent 的每一步都从这里走：核对有没有让它停下、照名单调用接口、记下做了什么。 */
export function createAgentService({
  app,
  transaction,
  readViewing,
  readApprovals,
  canConnect,
}: {
  /** 只在进程里用的那一份接口，见 gate.ts。 */
  app: FastifyInstance;
  transaction: OneTransaction;
  /** 这个人在网页上看哪里。 */
  readViewing: (userId: string) => Viewing | null;
  /** 等主人批准的，全部作品的。 */
  readApprovals: () => Promise<ApprovalSummary[]>;
  canConnect: boolean;
}) {
  const { db } = transaction;
  const call = callerOf(app);
  const sessions = new Map<string, AgentSession>();
  /** 正在做的步骤都带着它。主人让它停下时响一声，换上新的一个。stopped 是停好了。 */
  const newHalt = () => ({
    controller: new AbortController(),
    stopped: Promise.withResolvers<void>(),
  });
  let halt = newHalt();

  async function openSession(client: string, version: string): Promise<AgentSession> {
    const id = crypto.randomUUID();
    const session: AgentSession = { id, client: client || 'agent', staged: { current: null } };
    // 先记下再写库：一写完网页就会来读现在连着谁。
    sessions.set(id, session);
    try {
      await db
        .insertInto('agent_sessions')
        .values({ id, client: cut(client, 100) || 'agent', client_version: cut(version, 100) })
        .execute();
    } catch (error) {
      sessions.delete(id);
      throw error;
    }
    await forgetOldDetails(db);
    return session;
  }

  async function closeSession(id: string): Promise<void> {
    if (!sessions.delete(id)) return;
    await db
      .updateTable('agent_sessions')
      .set({ ended_at: sql<Date>`now()` })
      .where('id', '=', id)
      .execute();
  }

  /** 上次没有来得及记下断开的，例如断电。刚启动时调用。 */
  const closeLostSessions = () =>
    db
      .updateTable('agent_sessions')
      .set({ ended_at: sql<Date>`now()` })
      .where('ended_at', 'is', null)
      .execute();

  /**
   * 做一步。callId 由连接的那一头产生：没收到回答时用同一个再问，做过的不会再做，照样返回当时的回答。
   */
  async function runTool(
    sessionId: string,
    {
      callId,
      name,
      input,
      file = null,
    }: { callId: string; name: string; input: unknown; file?: GivenFile | null },
  ): Promise<ToolResult> {
    const session = sessions.get(sessionId);
    if (!session) throw new ApiError(404, 'not_found', '这个连接已经断开了');
    const tool = TOOLS.find((one) => one.name === name);
    if (!tool) return failure(`没有 ${name} 这个工具`);
    const parsed = inputOf(tool).safeParse(input ?? {});
    if (!parsed.success) return failure(`没有做。${describeProblems(parsed.error)}`);
    const user = await readOwner(db);
    const current = halt;
    const { signal } = current.controller;
    const caller = { kind: 'agent', user, activityId: callId, client: session.client } as const;
    const context: ToolContext = {
      call,
      file,
      activityId: callId,
      quote: (parsed.data as { owner_words?: string }).owner_words ?? '',
      staged: session.staged,
      readViewing: () => readViewing(user.id),
      recentlyUndone: () => readRecentlyUndone(db),
    };

    if (tool.kind === 'read') {
      try {
        const answer = await callAs(caller, () => tool.run(context, parsed.data));
        const isStopped = (await readControl(db)).stopped_at !== null;
        const isArchived = await isAboutArchived(db, parsed.data);
        return success(answer, [
          ...(isStopped ? [STOPPED_NOTE] : []),
          ...(isArchived ? [ARCHIVED_NOTE] : []),
        ]);
      } catch (error) {
        return failure(explain(error));
      }
    }

    const { owner_words: quote, ...fields } = parsed.data as { owner_words: string };
    const row = { id: callId, session_id: sessionId, tool: tool.name, quote };
    try {
      return await transaction.run(() =>
        callAs({ ...caller, signal }, async () => {
          await LOCK_TIMEOUT.execute(db);
          // 几步可以同时做，但主人点了停下就排在前面，后来的都等它，所以最多再做完正在做的。
          await sql`select pg_advisory_xact_lock_shared(${AGENT_LOCK})`.execute(db);
          const control = await db
            .selectFrom('agent_control')
            .select('stopped_at')
            .executeTakeFirstOrThrow();
          if (control.stopped_at) throw new StoppedError();
          // 先占住这个编号，同一步同时来两次时，后到的等到第一次做完。
          const added = await db
            .insertInto('agent_activities')
            .values({ ...row, status: 'done', summary: tool.title, answer: '' })
            .onConflict((conflict) => conflict.column('id').doNothing())
            .returning('id')
            .executeTakeFirst();
          if (!added) throw new RepeatedError();
          const { activity, ...answer } = await tool.run(context, fields);
          const result = success(answer);
          if (!activity) {
            await db.deleteFrom('agent_activities').where('id', '=', callId).execute();
            return result;
          }
          const undo = activity.undo && (await completeUndo(db, activity.undo));
          await db
            .updateTable('agent_activities')
            .set({
              work_id: activity.workId,
              episode_id: activity.episodeId ?? null,
              summary: cut(activity.summary, SUMMARY_MAX_LENGTH),
              target: activity.target ? JSON.stringify(activity.target) : null,
              changes: JSON.stringify(activity.changes ?? []),
              undo: undo ? JSON.stringify(undo) : null,
              // 图很大，再来问的时候也用不着。
              answer: JSON.stringify(withoutImages(result)),
            })
            .where('id', '=', callId)
            .execute();
          // 一步动了几部作品的，别的每一部里也要看得到。再来问时只认 callId 那一条，所以不会多记。
          for (const other of activity.others ?? []) {
            await db
              .insertInto('agent_activities')
              .values({
                ...{ ...row, id: crypto.randomUUID(), status: 'done', answer: '' },
                work_id: other.workId,
                summary: cut(other.summary, SUMMARY_MAX_LENGTH),
                target: other.target ? JSON.stringify(other.target) : null,
              })
              .execute();
          }
          return result;
        }),
      );
    } catch (thrown) {
      if (thrown instanceof RepeatedError) return readAnswer(db, callId);
      const error = explainRefusal(thrown);
      // 算到一半被停下的，等停好了再说：排着的导出取消了几份，要那时才知道。
      if (signal.aborted) await current.stopped.promise;
      const isStopped = error instanceof StoppedError || signal.aborted;
      const reason = isStopped
        ? `${STOPPED}${describeUnfinished(await readUnfinished(db))}${describeStoppedExports(await readExportsAfterStop())}${STOPPED_NEXT}`
        : explain(error);
      const problems = problemsOf(error);
      if (!isStopped && !(error instanceof ApiError)) {
        app.log.error({ err: error }, `agent 的 ${tool.name} 出错了，什么都没有改`);
      }
      const result = failure(
        isStopped ? reason : `没有做成，什么都没有改。${reason}`,
        problems.length > 0 ? { problems } : undefined,
      );
      const added = await db
        .insertInto('agent_activities')
        .values({
          ...row,
          status: isStopped ? 'refused' : 'failed',
          work_id: await findWorkId(db, fields),
          summary: isStopped
            ? `想${tool.title}，你让它停下了，没有做`
            : cut(
                [`${tool.title}，没有做成：${reason}`, ...problems].join('；'),
                SUMMARY_MAX_LENGTH,
              ),
          answer: JSON.stringify(result),
        })
        .onConflict((conflict) => conflict.column('id').doNothing())
        .returning('id')
        .executeTakeFirst();
      // 其实已经做好了，只是数据库的回答丢了。
      return added ? result : readAnswer(db, callId);
    }
  }

  /** 停下之后，它开始的导出怎么样了。没有停着时都是空的。 */
  async function readExportsAfterStop(): Promise<StoppedExports> {
    const { stopped_at: at } = await readControl(db);
    return at ? readStoppedExports(db) : { cancelled: 0, running: [] };
  }

  /**
   * 正在做的那一步做完才返回；返回之后，一步都不会再做。要算很久的（写白模）不等它算完，马上停下，那一步什么都没有
   * 改。它排着没开始的导出一起取消。
   */
  async function stop(user: CurrentUser): Promise<void> {
    const current = halt;
    // 先停下再去拿锁：正在做的每一步都共享着它。
    current.controller.abort(new StoppedError());
    try {
      await db.transaction().execute(async (trx) => {
        await sql`select pg_advisory_xact_lock(${AGENT_LOCK})`.execute(trx);
        await trx
          .updateTable('agent_control')
          .set({ stopped_at: sql<Date>`now()`, stopped_by: user.id })
          .where('stopped_at', 'is', null)
          .execute();
        await cancelWaitingExports(trx);
      });
    } finally {
      // 从现在起开始的步骤，自己会看到已经停下。
      if (halt === current) halt = newHalt();
      current.stopped.resolve();
    }
  }
  const resume = () =>
    db.updateTable('agent_control').set({ stopped_at: null, stopped_by: null }).execute();

  async function readOverview(workId: string | undefined): Promise<AgentOverview> {
    const seen = await db.selectFrom('agent_sessions').select('id').limit(1).executeTakeFirst();
    const control = await readControl(db);
    const waiting = await readApprovals();
    const rows = await db
      .selectFrom('agent_activities as activity')
      .innerJoin('agent_sessions as session', 'session.id', 'activity.session_id')
      .leftJoin('users', 'users.id', 'activity.undone_by')
      .selectAll('activity')
      .select(['session.client', 'users.username as undone_name'])
      .$if(workId !== undefined, (query) =>
        query.where((eb) =>
          eb.or([
            eb('activity.work_id', '=', workId as string),
            eb('activity.work_id', 'is', null),
          ]),
        ),
      )
      .orderBy('activity.created_at', 'desc')
      .limit(ACTIVITIES_SHOWN)
      .execute();
    return {
      canConnect,
      hasConnected: seen !== undefined,
      connected: [...new Set([...sessions.values()].map(({ client }) => agentName(client)))],
      stopped: control.stopped_at
        ? { at: control.stopped_at.toISOString(), by: control.username ?? '' }
        : null,
      approvals: {
        total: waiting.length,
        here: waiting.filter(({ work }) => workId === undefined || work.id === workId),
      },
      allowance: workId === undefined ? null : await readAllowance(db, workId),
      activities: rows.map(toActivity),
    };
  }

  /** 主人点了“改回去”。全部改回去，或者说明为什么不行、一处都不改。返回留下没有删的。 */
  const undo = (
    activityId: string,
    user: CurrentUser,
    accepted: readonly string[],
  ): Promise<string[]> =>
    transaction.run(() =>
      callAs({ kind: 'undo', user }, async () => {
        await LOCK_TIMEOUT.execute(db);
        const row = await db
          .selectFrom('agent_activities')
          .selectAll()
          .where('id', '=', activityId)
          .forUpdate()
          .executeTakeFirst();
        if (!row) throw new ApiError(404, 'not_found', '没有这一步');
        const state = undoStateOf(row);
        // 点了两次，或者没收到回答又点了一次。
        if (state === 'undone') return [];
        if (state === 'expired') {
          const message = `过了 ${AGENT_UNDO_DAYS} 天，原来的内容已经不留着了，不能改回去`;
          throw new ApiError(409, 'not_ready', message);
        }
        if (state === 'no') throw new ApiError(409, 'not_ready', '这一步不能改回去');
        const kept = await applyUndo(
          { db, call, userId: user.id, workId: row.work_id, accepted },
          row.undo as UndoStep[],
        );
        await db
          .updateTable('agent_activities')
          .set({ undone_at: sql<Date>`now()`, undone_by: user.id })
          .where('id', '=', activityId)
          .execute();
        return kept;
      }),
    );

  return {
    openSession,
    closeSession,
    closeLostSessions,
    runTool,
    stop,
    resume,
    readOverview,
    readExportsAfterStop,
    undo,
  };
}

/** notes 是要先知道的，写在说明前面。 */
function success({ text, data, image }: ToolAnswer, notes: readonly string[] = []): ToolResult {
  return {
    isError: false,
    content: [
      { type: 'text', text: [...notes, text].filter(Boolean).join('\n') },
      ...toData(data),
      ...(image
        ? [{ type: 'image' as const, data: image.base64, mimeType: image.contentType }]
        : []),
    ],
  };
}
const withoutImages = (result: ToolResult): ToolResult => ({
  ...result,
  content: result.content.filter(({ type }) => type !== 'image'),
});
const failure = (text: string, data?: unknown): ToolResult => ({
  isError: true,
  content: [{ type: 'text', text }, ...toData(data)],
});
const toData = (data: unknown) =>
  data === undefined ? [] : [{ type: 'text' as const, text: formatAgentData(data) }];

/** 为什么没有做成，和接下来怎么办。 */
function explain(error: unknown): string {
  if (!(error instanceof ApiError)) return 'studio 出错了，过一会儿再试一次；还是不行就告诉主人';
  const { code, message, extra } = error;
  if (code === 'version_conflict') {
    return '这里刚在别处改过，多半是主人在网页上改的。重新读一遍最新的，再决定还要不要改';
  }
  if (code === 'work_archived') {
    return '这部作品已归档，只能看，不能改，也不能生成。告诉主人；他说要接着做，再用 save_work 取回来（archived: false，填他的原话）';
  }
  if (!Array.isArray(extra.problems)) return message;
  const more = extra.problems.length - PROBLEMS_MAX;
  return `${message}。只改 problems 里的地方再交，没有问题的不用重写（mode: replace）${more > 0 ? `。先列出 ${PROBLEMS_MAX} 处，还有 ${more} 处` : ''}`;
}
const PROBLEMS_MAX = 40;
/** 和原文对不上的地方，里面引用了剧本的字，所以和说明分开放。 */
const problemsOf = (error: unknown): string[] =>
  error instanceof ApiError && Array.isArray(error.extra.problems)
    ? error.extra.problems.slice(0, PROBLEMS_MAX).map((problem) => cut(String(problem), 300))
    : [];

const readControl = (db: Kysely<Database>) =>
  db
    .selectFrom('agent_control')
    .leftJoin('users', 'users.id', 'agent_control.stopped_by')
    .select(['agent_control.stopped_at', 'users.username'])
    .executeTakeFirstOrThrow();

async function readAnswer(db: Kysely<Database>, id: string): Promise<ToolResult> {
  const { answer } = await db
    .selectFrom('agent_activities')
    .select('answer')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return answer ? JSON.parse(answer) : failure('这一步早就做过了，用读的工具看现在的样子');
}

/** 没有做成的也要列在那部作品里。参数里的作品可能不存在，也可能已经删掉了。 */
async function findWorkId(db: Kysely<Database>, fields: object): Promise<string | null> {
  const workId = 'workId' in fields ? fields.workId : undefined;
  if (typeof workId !== 'string') return null;
  const row = await db
    .selectFrom('works')
    .select('id')
    .where('id', '=', workId)
    // 删掉的只剩名字，不能再往上面记，记成没有作品的。
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  return row?.id ?? null;
}

async function readRecentlyUndone(db: Kysely<Database>): Promise<string[]> {
  const rows = await db
    .selectFrom('agent_activities')
    .select('summary')
    .where('undone_at', '>', sql<Date>`now() - interval '1 day'`)
    .orderBy('undone_at', 'desc')
    .limit(10)
    .execute();
  return rows.map(({ summary }) => summary);
}

/** 改之前和之后的内容太久了就清掉，只留做了什么。 */
const forgetOldDetails = (db: Kysely<Database>) =>
  db
    .updateTable('agent_activities')
    .set({
      undo_expired: sql<boolean>`undo is not null or undo_expired`,
      undo: null,
      changes: '[]',
      answer: '',
    })
    .where('created_at', '<', sql<Date>`now() - make_interval(days => ${AGENT_UNDO_DAYS})`)
    .where('answer', '<>', '')
    .execute();

const DAY_MS = 24 * 60 * 60 * 1000;
function undoStateOf(
  row: Pick<Selectable<AgentActivitiesTable>, 'undo' | 'undo_expired' | 'undone_at' | 'created_at'>,
): UndoState {
  if (row.undone_at) return 'undone';
  if (row.undo_expired) return 'expired';
  if (!row.undo) return 'no';
  return Date.now() - row.created_at.getTime() > AGENT_UNDO_DAYS * DAY_MS ? 'expired' : 'yes';
}

const toActivity = (
  row: Selectable<AgentActivitiesTable> & { client: string; undone_name: string | null },
): AgentActivity => ({
  id: row.id,
  agent: agentName(row.client),
  workId: row.work_id,
  tool: row.tool,
  status: row.status,
  summary: row.summary,
  quote: row.quote,
  target: row.target,
  changes: row.changes,
  undo: undoStateOf(row),
  undoneBy: row.undone_name,
  at: row.created_at.toISOString(),
});

export type { Tool };
