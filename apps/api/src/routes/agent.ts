import { type AgentOverview, agentOverviewQuerySchema, agentUndoSchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { currentUser } from '../access.ts';
import type { AgentService } from '../agent/service.ts';
import { idParamsSchema } from './settings.ts';

/** 网页右边“agent 在做什么”那一栏。都是主人用的，agent 一条也不能用。 */
export function agentRoutes(app: FastifyInstance, { agent }: { agent: AgentService }) {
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

  /** kept：建好之后又改过或者用上了，所以留下没有删的。 */
  app.post('/api/agent/activities/:id/undo', async (request): Promise<{ kept: string[] }> => {
    const { id } = idParamsSchema.parse(request.params);
    const { accepted } = agentUndoSchema.parse(request.body ?? {});
    return { kept: await agent.undo(id, currentUser(request), accepted) };
  });
}
