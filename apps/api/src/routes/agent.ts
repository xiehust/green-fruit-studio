import type { Database } from '@green-fruit/db';
import {
  type AgentCancellation,
  type AgentOverview,
  type AgentUnfinished,
  agentOverviewQuerySchema,
  agentUndoSchema,
  agentUnfinishedQuerySchema,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import type { AgentService } from '../agent/service.ts';
import { cancelUnsent, readUnfinished } from '../agent/unsent.ts';
import { idParamsSchema } from './settings.ts';

/** 网页右边“agent 在做什么”那一栏。都是主人用的，agent 一条也不能用。 */
export function agentRoutes(
  app: FastifyInstance,
  { agent, db }: { agent: AgentService; db: Kysely<Database> },
) {
  app.get('/api/agent', async (request): Promise<AgentOverview> => {
    return agent.readOverview(agentOverviewQuerySchema.parse(request.query).workId);
  });

  app.post('/api/agent/stop', async (request, reply) => {
    await agent.stop(currentUser(request));
    return reply.code(204).send();
  });
  app.post('/api/agent/resume', async (_request, reply) => {
    await agent.resume();
    return reply.code(204).send();
  });

  /** 停下的时候，它开始的导出取消了几份，还有哪几份正在做。 */
  app.get('/api/agent/stopped-exports', () => agent.readExportsAfterStop());

  /** 停下、收回额度之后，还会照常交的有几个，和把它们一起取消。 */
  app.get('/api/agent/unfinished', async (request): Promise<AgentUnfinished> => {
    return readUnfinished(db, agentUnfinishedQuerySchema.parse(request.query).workId);
  });
  app.post('/api/agent/unfinished/cancel', async (request): Promise<AgentCancellation> => {
    const { workId } = agentUnfinishedQuerySchema.parse(request.body);
    return cancelUnsent(db, currentUser(request).id, workId);
  });

  /** kept：建好之后又改过或者用上了，所以留下没有删的。 */
  app.post('/api/agent/activities/:id/undo', async (request): Promise<{ kept: string[] }> => {
    const { id } = idParamsSchema.parse(request.params);
    const { accepted } = agentUndoSchema.parse(request.body ?? {});
    return { kept: await agent.undo(id, currentUser(request), accepted) };
  });
}
