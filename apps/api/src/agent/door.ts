import { chmod, lstat, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { type AgentHello, MUSIC_LIMITS, VIDEO_IMPORT_LIMITS } from '@green-fruit/shared';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { ApiError, handleError } from '../errors.ts';
import type { AgentService } from './service.ts';
import { describeTools } from './tools/index.ts';

/** 能和一步一起交的文件，最大的是视频。各自的上限由接口再查一遍。 */
const FILE_MAX_BYTES = Math.max(MUSIC_LIMITS.maxBytes, VIDEO_IMPORT_LIMITS.maxBytes);
/** 一次最多交这么多，和交拆好的剧本的上限一样。 */
const BODY_MAX_BYTES = 4_000_000;

const sessionSchema = z.strictObject({ client: z.string(), version: z.string() });
const callSchema = z.strictObject({
  sessionId: z.uuid(),
  callId: z.uuid(),
  input: z.unknown(),
});
const fileCallSchema = callSchema.extend({
  file: z.strictObject({
    name: z.string().min(1).max(1000),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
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
  /**
   * 带着一个文件的一步：第一行是和上面一样的 JSON，换行之后是文件的内容。文件边收边交给工具，它像网页上传一样调用接口，
   * 格式、大小和时长都由那个接口核对。
   */
  door.addContentTypeParser(
    'application/octet-stream',
    { bodyLimit: BODY_MAX_BYTES + FILE_MAX_BYTES },
    (_request, body, done) => done(null, body),
  );
  door.post('/tools/:name/file', async (request) => {
    const { name } = paramsSchema.parse(request.params);
    if (!(request.body instanceof Readable)) {
      throw new ApiError(400, 'invalid_input', '没有收到文件');
    }
    const { head, content, drain } = await splitHead(request.body);
    try {
      const { sessionId, callId, input, file } = fileCallSchema.parse(JSON.parse(head));
      return await agent.runTool(sessionId, {
        ...{ callId, name, input },
        file: { ...file, content },
      });
    } finally {
      // 没有用上的也收完。对方还在写时就回答，它会当成断开了。
      await drain();
    }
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

/** 把第一行和后面的内容分开。 */
async function splitHead(body: Readable) {
  const chunks: AsyncIterator<Buffer> = body[Symbol.asyncIterator]();
  let head = Buffer.alloc(0);
  let end = -1;
  while (end === -1) {
    const { value, done } = await chunks.next();
    if (done || head.length > BODY_MAX_BYTES) {
      throw new ApiError(400, 'invalid_input', '第一行不完整，或者太长');
    }
    head = Buffer.concat([head, value]);
    end = head.indexOf('\n');
  }
  async function* rest() {
    yield head.subarray(end + 1);
    for (let next = await chunks.next(); !next.done; next = await chunks.next()) yield next.value;
  }
  const content = Readable.from(rest(), { objectMode: false });
  // 没有人在读的时候断开了，不能让整个服务跟着出错。
  content.on('error', () => {});
  const drain = async () => {
    try {
      while (!(await chunks.next()).done);
    } catch {
      // 对方已经走了。
    }
  };
  return { head: head.subarray(0, end).toString(), content, drain };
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
