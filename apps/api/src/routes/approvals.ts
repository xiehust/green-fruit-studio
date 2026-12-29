import type { Database } from '@green-fruit/db';
import {
  type Allowance,
  type Approval,
  type ApprovalDetails,
  type ApprovalList,
  allowanceInputSchema,
  approvalsQuerySchema,
  approveSchema,
  declineSchema,
  type Proposal,
  type Proposed,
} from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { currentUser } from '../access.ts';
import { endAllowance, readAllowances, setAllowance } from '../agent/allowances.ts';
import type { ApprovalService } from '../agent/approvals.ts';
import { ApiError } from '../errors.ts';
import { idParamsSchema } from './settings.ts';

interface Options {
  approvals: ApprovalService;
}

/** 看有哪几份，网页和 agent 都能用。 */
function readRoutes(app: FastifyInstance, { approvals }: Options) {
  app.get('/api/approvals', async (request): Promise<ApprovalList> => {
    return approvals.list(approvalsQuerySchema.parse(request.query).workId);
  });
  app.get('/api/approvals/:id', async (request): Promise<Approval> => {
    return approvals.read(idParamsSchema.parse(request.params).id);
  });
}

/** 网页用的：主人批准或者不批准。谁能点付费的按钮，谁就能批准。 */
export function approvalRoutes(app: FastifyInstance, { approvals }: Options) {
  readRoutes(app, { approvals });

  /** 每一项点开看到的提示词、定稿和台词，和 items 一一对应。 */
  app.get('/api/approvals/:id/details', async (request): Promise<(ApprovalDetails | null)[]> => {
    return approvals.readDetails(idParamsSchema.parse(request.params).id);
  });

  // 重复点、没收到回答再点，都返回第一次的结果。
  app.post('/api/approvals/:id/approve', async (request): Promise<Approval> => {
    const { id } = idParamsSchema.parse(request.params);
    return approvals.approve(id, currentUser(request), approveSchema.parse(request.body));
  });

  app.post('/api/approvals/:id/decline', async (request): Promise<Approval> => {
    const { id } = idParamsSchema.parse(request.params);
    const { reason } = declineSchema.parse(request.body);
    return approvals.decline(id, currentUser(request), reason);
  });
}

/** 主人给一部作品的额度。agent 只能看还剩多少，给、改和收回的接口它的那一份里没有。 */
export function allowanceRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  app.get('/api/allowances', async (): Promise<Allowance[]> => readAllowances(db));

  app.post('/api/works/:id/allowance', async (request): Promise<Allowance | null> => {
    const { id } = idParamsSchema.parse(request.params);
    return setAllowance(db, id, currentUser(request), allowanceInputSchema.parse(request.body));
  });

  app.delete('/api/works/:id/allowance', async (request, reply) => {
    await endAllowance(db, idParamsSchema.parse(request.params).id, currentUser(request));
    return reply.code(204).send();
  });
}

/** agent 用的：提一份，撤回自己提的。 */
export function proposalRoutes(app: FastifyInstance, { approvals }: Options) {
  readRoutes(app, { approvals });
  app.get(
    '/api/works/:id/allowance',
    async (request): Promise<{ allowance: Allowance | null }> => ({
      allowance: await approvals.readAllowance(idParamsSchema.parse(request.params).id),
    }),
  );

  app.post('/api/approvals', async (request): Promise<Proposed> => {
    const { agent } = request;
    if (!agent) throw new ApiError(403, 'forbidden', '只有 agent 能提');
    const { activityId, client } = agent;
    const proposer = { user: currentUser(request), activityId, client };
    return approvals.propose(proposer, request.body as Proposal);
  });

  app.post('/api/approvals/:id/withdraw', async (request): Promise<Approval> => {
    return approvals.withdraw(idParamsSchema.parse(request.params).id);
  });
}
