import type { Database } from '@green-fruit/db';
import { addAgentBreakdown, SubmissionError, submitJobs } from '@green-fruit/jobs';
import { readAnswer } from '@green-fruit/models';
import type { TextRuntime } from '@green-fruit/models/text';
import {
  applyOperations,
  type Breakdown,
  breakdownChangesSchema,
  breakdownConfirmSchema,
  breakdownRevertSchema,
  breakdownSubmissionSchema,
  type ConfirmedEpisode,
  describeOperations,
  OperationError,
  pastedScriptSchema,
  readSource,
  SCRIPT_FILE_MAX_BYTES,
  SCRIPT_MAX_LENGTH,
  type Script,
  type ScriptEpisode,
  scriptUploadQuerySchema,
  shotsOf,
  type WorkScripts,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { confirmBreakdown, findBreakdown, reviseBreakdown } from '../breakdowns.ts';
import { violatesUnique } from '../database-errors.ts';
import { findEpisode } from '../episodes.ts';
import { ApiError } from '../errors.ts';
import { onClosed } from '../on-closed.ts';
import { readUploadedScript, TooBusyError } from '../script-file-thread.ts';
import { ScriptFileError } from '../script-files.ts';
import {
  findScript,
  findScriptEpisode,
  importScript,
  readKnown,
  readWorkScripts,
  toInput,
  toQuote,
} from '../scripts.ts';
import { chooseTextModel } from '../text-model.ts';
import { findWork, idParamsSchema } from './settings.ts';

/** JSON 里一个字最多占 6 个字节（\uXXXX）。 */
const PASTE_MAX_BYTES = SCRIPT_MAX_LENGTH * 6 + 10_000;

/** 一集拆好的结果。最长的一集也用不到这么多，只防止出错。 */
const AGENT_ANSWER_MAX_BYTES = 4_000_000;
const agentAnswerSchema = z.strictObject({
  requestId: z.uuid(),
  /** 格式由 readAnswer 逐项核对，这里不相信任何字段。 */
  answer: z.unknown(),
  acceptProblems: z.boolean(),
});

/** 导入剧本，拆成拆分稿，修改和确认。拆分在后台任务进程里执行。 */
export function scriptRoutes(
  app: FastifyInstance,
  { db, runtime }: { db: Kysely<Database>; runtime: TextRuntime },
) {
  app.get('/api/works/:id/scripts', async (request): Promise<WorkScripts> => {
    return readWorkScripts(db, runtime, idParamsSchema.parse(request.params).id);
  });

  app.post(
    '/api/works/:id/scripts',
    { bodyLimit: PASTE_MAX_BYTES },
    async (request, reply): Promise<Script> => {
      const work = await findWork(db, idParamsSchema.parse(request.params).id);
      const { requestId, name, text } = pastedScriptSchema.parse(request.body);
      const { id, created } = await importScript(db, {
        workId: work.id,
        userId: currentUser(request).id,
        script: { requestId, name, format: 'paste', content: text, notes: [] },
      });
      if (created) reply.code(201);
      return findScript(db, runtime, id);
    },
  );

  app.register(async (uploads) => {
    // 和上传图片一样，文件直接放在请求内容里，类型固定，不相信浏览器填写的。
    uploads.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: SCRIPT_FILE_MAX_BYTES },
      (_request, body, done) => done(null, body),
    );
    uploads.post('/api/works/:id/scripts/file', async (request, reply): Promise<Script> => {
      const work = await findWork(db, idParamsSchema.parse(request.params).id);
      const { requestId, fileName } = scriptUploadQuerySchema.parse(request.query);
      if (!Buffer.isBuffer(request.body)) {
        throw new ApiError(400, 'invalid_input', '没有收到文件');
      }
      const connection = new AbortController();
      const forget = onClosed(reply, () =>
        connection.abort(new ApiError(400, 'request_failed', '连接已经断开')),
      );
      const { signal } = connection;
      const file = await readUploadedScript(request.body, fileName, { signal })
        .catch((error) => {
          if (error instanceof TooBusyError) {
            // 用 429，不用 503：确定没有导入，页面也要能显示这句话。
            throw new ApiError(429, 'busy', '现在同时导入的太多，请过一会儿再试');
          }
          if (!(error instanceof ScriptFileError)) throw error;
          throw new ApiError(400, 'unreadable_file', error.message);
        })
        .finally(forget);
      const { id, created } = await importScript(db, {
        workId: work.id,
        userId: currentUser(request).id,
        script: { requestId, name: fileName, ...file },
      });
      if (created) reply.code(201);
      return findScript(db, runtime, id);
    });
  });

  app.get('/api/scripts/:id', async (request): Promise<Script> => {
    return findScript(db, runtime, idParamsSchema.parse(request.params).id);
  });

  app.get('/api/script-episodes/:id', async (request): Promise<ScriptEpisode> => {
    return findScriptEpisode(db, runtime, idParamsSchema.parse(request.params).id);
  });

  /** 每集一个任务，一起提交；之后各做各的，一集失败不影响别的。重试也用它，带新的请求编号。 */
  app.post('/api/works/:id/breakdowns', async (request, reply): Promise<WorkScripts> => {
    const work = await findWork(db, idParamsSchema.parse(request.params).id);
    const { requestId, fingerprint, scriptEpisodes } = breakdownSubmissionSchema.parse(
      request.body,
    );
    const submitted = await db
      .selectFrom('jobs')
      .select('id')
      .where('request_id', '=', requestId)
      .executeTakeFirst();
    if (submitted) return readWorkScripts(db, runtime, work.id);

    const model = await chooseTextModel(db, runtime);
    if (model.problem) throw new ApiError(409, 'not_ready', model.problem);
    if (toQuote(model).fingerprint !== fingerprint) {
      const message = '语言模型或单价刚刚变了，没有提交。请看过最新的再确认';
      throw new ApiError(409, 'quote_changed', message);
    }
    const lastJobIds = new Map(scriptEpisodes.map(({ id, lastJobId }) => [id, lastJobId]));
    const episodes = await db
      .selectFrom('script_episodes')
      .select(['id', 'title', 'paragraphs'])
      .where('work_id', '=', work.id)
      .where('id', 'in', [...lastJobIds.keys()])
      .orderBy('position')
      .execute();
    if (episodes.length !== lastJobIds.size) {
      throw new ApiError(404, 'not_found', '没有这一集剧本');
    }
    const known = await readKnown(db, work.id);
    await submitJobs(db, {
      requestId,
      workId: work.id,
      userId: currentUser(request).id,
      agentActivityId: request.agent?.activityId ?? null,
      jobs: episodes.map((episode) => {
        const { input, cents } = toInput(episode, known, model);
        return {
          item: episode.id,
          model,
          kind: 'breakdown',
          scriptEpisodeId: episode.id,
          lastJobId: lastJobIds.get(episode.id) ?? null,
          textModelId: model.id,
          input,
          estimatedCents: cents,
        };
      }),
    }).catch((error) => {
      if (error instanceof SubmissionError) throw new ApiError(409, error.code, error.message);
      if (!violatesUnique(error, 'jobs_one_pending_breakdown_per_episode')) throw error;
      throw new ApiError(409, 'not_ready', '有一集正在拆，没有提交。请等它拆完');
    });
    reply.code(201);
    return readWorkScripts(db, runtime, work.id);
  });

  /**
   * 外面的 agent 读完剧本，自己拆好的一份。核对和模型拆的完全一样；有不合格的就退回去让它改，它确定原文就是这样
   * 时才收下，问题留给主人看。
   */
  app.post(
    '/api/script-episodes/:id/agent-breakdowns',
    { bodyLimit: AGENT_ANSWER_MAX_BYTES },
    async (request, reply): Promise<Breakdown> => {
      const { agent } = request;
      if (!agent) throw new ApiError(403, 'forbidden', '只有连上来的 agent 能这样交');
      const { id } = idParamsSchema.parse(request.params);
      const { requestId, answer, acceptProblems } = agentAnswerSchema.parse(request.body);
      const episode = await db
        .selectFrom('script_episodes')
        .select(['id', 'work_id', 'title', 'paragraphs'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!episode) throw new ApiError(404, 'not_found', '没有这一集剧本');
      const { title, paragraphs } = episode;
      const { content, problems } = readAnswer(readSource(paragraphs), title, answer);
      if (shotsOf(content).length === 0) {
        throw new ApiError(400, 'invalid_input', '没有一个能用的镜头，没有保存', { problems });
      }
      if (problems.length > 0 && !acceptProblems) {
        throw new ApiError(409, 'not_ready', '和原文核对不上，没有保存', { problems });
      }
      const draft = await addAgentBreakdown(db, {
        requestId,
        activityId: agent.activityId,
        client: agent.client,
        workId: episode.work_id,
        scriptEpisodeId: id,
        userId: currentUser(request).id,
        input: { title, paragraphs, known: await readKnown(db, episode.work_id) },
        content,
        problems,
      });
      if (draft.created) reply.code(201);
      return findBreakdown(db, draft.id);
    },
  );

  app.get('/api/breakdowns/:id', async (request): Promise<Breakdown> => {
    return findBreakdown(db, idParamsSchema.parse(request.params).id);
  });

  app.patch('/api/breakdowns/:id', async (request): Promise<Breakdown> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, operations } = breakdownChangesSchema.parse(request.body);
    const userId = currentUser(request).id;
    return reviseBreakdown(db, { id, version, saveId, userId }, async ({ source, content }) => {
      try {
        const next = applyOperations(source, content, operations);
        return { content: next, label: describeOperations(operations) };
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
        throw new ApiError(400, 'invalid_input', error.message);
      }
    });
  });

  /** 退回到之前的某一版。也是新的一版，所以还能再退回来。 */
  app.post('/api/breakdowns/:id/revert', async (request): Promise<Breakdown> => {
    const { id } = idParamsSchema.parse(request.params);
    const { version, saveId, to } = breakdownRevertSchema.parse(request.body);
    const userId = currentUser(request).id;
    return reviseBreakdown(db, { id, version, saveId, userId }, async ({ readVersion }) => ({
      content: await readVersion(to),
      label: `退回到第 ${to} 版`,
    }));
  });

  /** 确认一。返回新建的那一集；重复提交返回同一集。 */
  app.post('/api/breakdowns/:id/confirm', async (request, reply): Promise<ConfirmedEpisode> => {
    const { id } = idParamsSchema.parse(request.params);
    const input = breakdownConfirmSchema.parse(request.body);
    const { episodeId, created, added } = await confirmBreakdown(db, {
      id,
      ...input,
      userId: currentUser(request).id,
    });
    if (created) reply.code(201);
    return { ...(await findEpisode(db, episodeId)), added };
  });
}
