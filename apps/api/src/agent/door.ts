import { chmod, lstat, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AgentHello } from '@green-fruit/shared';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { ApiError, handleError } from '../errors.ts';
import type { AgentService } from './service.ts';
import { describeTools } from './tools/index.ts';

/** 一次最多交这么多，和交拆好的剧本的上限一样。 */
const BODY_MAX_BYTES = 4_000_000;

const sessionSchema = z.strictObject({ client: z.string(), version: z.string() });
const callSchema = z.strictObject({
  sessionId: z.uuid(),
  callId: z.uuid(),
  input: z.unknown(),
});
const paramsSchema = z.object({ name: z.string() });

/**
 * agent 进来的门：一个 Unix socket，只有这一个系统用户能连。门里面只有“列出工具”和“调用工具”，不能直接调用接口。
 *
 * 能不能连由系统按目录和文件的权限决定，不用密码；所以打开之前先核对目录真的只有自己能进，不对就不开。Node 没有办法
 * 问对方是哪个用户，同一个用户的别的程序也能连，这一点写在 docs/skill-pack.md 里。
 */
export async function openDoor({
  path,
  agent,
  log,
}: {
  path: string;
  agent: AgentService;
  log: FastifyBaseLogger;
}): Promise<{ close: () => Promise<void> }> {
  await requirePrivate(dirname(path));
  const door = Fastify({
    loggerInstance: log,
    bodyLimit: BODY_MAX_BYTES,
    exposeHeadRoutes: false,
    // 正开着的连接不等，直接断开：那一头会自己再连。
    forceCloseConnections: true,
  });
  door.removeContentTypeParser('text/plain');
  door.setErrorHandler(handleError);

  door.get('/tools', async () => ({ tools: describeTools() }));

  /** 连上来。回答一直不结束，断开就是它走了，所以不用它自己来说一声。 */
  door.post('/sessions', async (request, reply) => {
    const { client, version } = sessionSchema.parse(request.body);
    const session = await agent.openSession(client, version);
    const { raw } = reply.hijack();
    const leave = () => {
      agent.closeSession(session.id).catch((error) => log.error({ err: error }, '没有记下断开'));
    };
    if (raw.destroyed) return leave();
    raw.once('close', leave);
    raw.writeHead(200, { 'content-type': 'application/x-ndjson' });
    raw.write(`${JSON.stringify({ sessionId: session.id } satisfies AgentHello)}\n`);
  });

  door.post('/tools/:name', async (request) => {
    const { name } = paramsSchema.parse(request.params);
    const { sessionId, callId, input } = callSchema.parse(request.body);
    return agent.runTool(sessionId, { callId, name, input });
  });
  door.setNotFoundHandler(() => {
    throw new ApiError(404, 'not_found', '没有这个地址');
  });

  await agent.closeLostSessions();
  await removeOldSocket(path);
  await door.listen({ path });
  await chmod(path, 0o600);
  return { close: () => door.close() };
}

/** 目录是自己的，别人进不去，也不是一个链接。 */
async function requirePrivate(directory: string): Promise<void> {
  const info = await lstat(directory);
  const isPrivate =
    info.isDirectory() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
  if (isPrivate) return;
  throw new Error(`${directory} 别的用户也能进，没有打开给 agent 用的门。请执行 chmod 700 改好它`);
}

/** 上次没有好好退出时留下的。只删 socket，别的文件不碰。 */
async function removeOldSocket(path: string): Promise<void> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!info) return;
  if (!info.isSocket()) throw new Error(`${path} 已经有一个别的文件`);
  await rm(path);
}
