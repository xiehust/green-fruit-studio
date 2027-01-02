import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import session from '@fastify/session';
import fastifyStatic from '@fastify/static';
import { createDatabase, type Database } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import type { Kysely } from 'kysely';
import type { Pool } from 'pg';
import { z } from 'zod';
import { addAccessControl, SESSION_MAX_AGE_MS } from './access.ts';
import { type ApprovalService, createApprovals } from './agent/approvals.ts';
import { callerOf } from './agent/call.ts';
import { addAgentGate } from './agent/gate.ts';
import { createOneTransaction, type OneTransaction } from './agent/one-transaction.ts';
import { type AgentService, createAgentService } from './agent/service.ts';
import { createChangeFeed } from './change-feed.ts';
import type { AppConfig } from './config.ts';
import { ApiError, handleError } from './errors.ts';
import { aboutRoutes } from './routes/about.ts';
import { agentRoutes } from './routes/agent.ts';
import { allowanceRoutes, approvalRoutes, proposalRoutes } from './routes/approvals.ts';
import { archiveRoutes } from './routes/archive.ts';
import { batchRoutes } from './routes/batches.ts';
import { candidateRoutes } from './routes/candidates.ts';
import { canvasRoutes } from './routes/canvas.ts';
import { changeRoutes } from './routes/changes.ts';
import { contactSheetRoutes } from './routes/contact-sheets.ts';
import { deletionRoutes } from './routes/deletion.ts';
import { episodeRoutes } from './routes/episodes.ts';
import { exportRoutes } from './routes/exports.ts';
import { finalCutRoutes } from './routes/final-cuts.ts';
import { heldJobRoutes } from './routes/held-jobs.ts';
import { homeRoutes } from './routes/home.ts';
import { imageRoutes } from './routes/images.ts';
import { jobRoutes } from './routes/jobs.ts';
import { mediaRoutes } from './routes/media.ts';
import { memberRoutes } from './routes/members.ts';
import { musicRoutes } from './routes/music.ts';
import { previzRoutes } from './routes/previzes.ts';
import { providerRoutes } from './routes/providers.ts';
import { recordingRoutes } from './routes/recordings.ts';
import { referenceVoiceRoutes } from './routes/reference-voices.ts';
import { referenceRoutes } from './routes/references.ts';
import { regroupRoutes } from './routes/regroup.ts';
import { rescriptRoutes } from './routes/rescripts.ts';
import { sampleRoutes } from './routes/samples.ts';
import { scriptRoutes } from './routes/scripts.ts';
import { sessionRoutes } from './routes/session.ts';
import { settingRoutes } from './routes/settings.ts';
import { shotRoutes } from './routes/shots.ts';
import { songCutRoutes } from './routes/song-cut.ts';
import { soundRoutes } from './routes/sounds.ts';
import { timelineRoutes } from './routes/timeline.ts';
import { videoImportRoutes } from './routes/video-imports.ts';
import { videoModelRoutes } from './routes/video-models.ts';
import { voiceRoutes } from './routes/voices.ts';
import { workRoutes } from './routes/works.ts';
import { createSessionStore } from './session-store.ts';
import { createViewing } from './viewing.ts';

declare module 'fastify' {
  interface FastifyInstance {
    /** 接 agent 的门用它，见 agent/door.ts。 */
    agentService: AgentService;
    /** agent 用的那一份接口，只给测试看名单对不对。 */
    agentApp: FastifyInstance;
  }
}

const HEALTH_CHECK_TIMEOUT_MS = 3000;
/** 查询超时后 pg 会丢掉这个连接。没有它，卡住的连接会一直占着连接池，数据库恢复后也用不了。 */
const HEALTH_CHECK_QUERY = { text: 'select 1', query_timeout: HEALTH_CHECK_TIMEOUT_MS };

z.config(z.locales.zhCN());

export interface AppOptions {
  pool: Pool;
  media: MediaStore;
  config: AppConfig;
  /** 构建好的界面目录。不存在时只提供接口，开发时界面由 Vite 提供。 */
  webRoot: string;
  logStream?: { write(line: string): void };
}

export async function buildApp({ pool, media, config, webRoot, logStream }: AppOptions) {
  const db = createDatabase(pool);
  const https = config.appOrigin.startsWith('https:');

  const logger: FastifyServerOptions['logger'] = {
    // PostgreSQL 的错误详情可能带出整行数据，包括密码哈希。
    redact: ['err.detail', 'err.where', 'err.parameters'],
    // 日志会发给别人看，不写电脑的名字。
    base: { pid: process.pid },
    ...(logStream ? { stream: logStream } : {}),
  };
  const app = Fastify({
    logger,
    trustProxy: config.trustedProxies.length > 0 ? config.trustedProxies : false,
    routerOptions: { ignoreTrailingSlash: true },
    exposeHeadRoutes: false,
  });
  const transaction = createOneTransaction(pool);
  const { agentApp, approvals } = await buildAgentApp(
    transaction,
    { db: transaction.db, pool, media, config },
    app.log,
  );
  // 主人在看哪里：网页告诉它，agent 问的时候才给。
  const viewing = createViewing();
  const agent = createAgentService({
    app: agentApp,
    transaction,
    readViewing: viewing.readViewing,
    readApprovals: approvals.readPending,
    canConnect: config.hasAgentDoor,
  });
  app.addHook('onClose', () => agentApp.close());
  app.decorate('agentApp', agentApp);
  app.decorate('agentService', agent);
  // 只接受 JSON，上传图片、录音、视频和剧本的路由另外接受 application/octet-stream。浏览器跨站表单能发出的类型都会被拒绝。
  app.removeContentTypeParser('text/plain');
  app.setErrorHandler(handleError);

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    strictTransportSecurity: https,
  });
  // 不用登录时不发 Cookie，也不看它。
  if (config.needsSignIn) await addSessions(app, { db, config });

  const { readSignedIn } = addAccessControl(app, {
    db,
    appOrigin: config.appOrigin,
    needsSignIn: config.needsSignIn,
  });
  app.addHook('onSend', async (request, reply) => {
    // 数据都不留在浏览器里。只有小图自己写明可以留，每次用之前仍要来核对。
    if (request.url.startsWith('/api/') && !reply.hasHeader('cache-control')) {
      reply.header('cache-control', 'no-store');
    }
  });

  app.get('/api/health', async (request, reply) => {
    try {
      // 总时间都算在内，包括等待连接。
      await withTimeout(pool.query(HEALTH_CHECK_QUERY), HEALTH_CHECK_TIMEOUT_MS);
      return { status: 'ok' };
    } catch (error) {
      // 不登录就能访问，所以只说不可用，原因写在日志里。
      request.log.error({ err: error }, '健康检查：数据库不可用');
      return reply.code(503).send({ status: 'unavailable' });
    }
  });
  addRoutes(app, { db, pool, media, config });
  aboutRoutes(app, { webRoot });
  sampleRoutes(app, { db });
  agentRoutes(app, { agent, db });
  // 批准的接口只在网页这一份里登记，agent 的那一份里没有。
  approvalRoutes(app, { approvals });
  allowanceRoutes(app, { db });
  // 删除作品也只有网页有。
  deletionRoutes(app, { db, media });
  changeRoutes(app, { readSignedIn, feed: createChangeFeed(pool, app.log), viewing });
  // 未知接口也要先登录，并且不会落到下面的界面文件上。
  app.all('/api/*', async () => {
    throw new ApiError(404, 'not_found', '没有这个接口');
  });

  const hasWeb = existsSync(webRoot);
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webRoot,
      // 构建时压缩好的 .br 和 .gz，按浏览器支持的发。
      preCompressed: true,
      cacheControl: false,
      setHeaders(reply, path) {
        // assets/ 里的文件名带指纹，内容变了名字就变，可以一直缓存。其余的每次都要核对。
        const isFingerprinted = path.startsWith(join(webRoot, 'assets') + sep);
        // 每个响应都会延长登录，带着会话的 cookie，所以只让浏览器自己存，不让中间的代理存。
        const cache = isFingerprinted
          ? 'private, max-age=31536000, immutable'
          : 'private, no-cache';
        reply.header('cache-control', cache);
      },
    });
  }
  app.setNotFoundHandler((request, reply) => {
    // 更新之后，旧页面要的脚本已经不在了。要如实回答没有，返回页面的话浏览器会当成脚本去读。
    if (request.url.startsWith('/assets/')) {
      reply.header('cache-control', 'no-store');
      throw new ApiError(404, 'not_found', '没有这个文件，可能刚刚更新过版本，请刷新页面');
    }
    // 界面的地址由浏览器端路由处理，刷新时都返回同一个页面。
    if (hasWeb && request.method === 'GET') return reply.sendFile('index.html');
    throw new ApiError(404, 'not_found', '没有这个地址');
  });

  return app;
}

/** 登录记在数据库里，浏览器拿着签过名的编号。 */
async function addSessions(
  app: FastifyInstance,
  { db, config }: { db: Kysely<Database>; config: AppConfig },
) {
  const https = config.appOrigin.startsWith('https:');
  await app.register(cookie);
  await app.register(session, {
    secret: config.sessionSecret,
    store: createSessionStore(db),
    // __Host- 前缀要求 Secure，只能在 https 下使用。
    cookieName: https ? '__Host-studio' : 'studio',
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'strict',
      secure: https,
      path: '/',
      maxAge: SESSION_MAX_AGE_MS,
    },
  });
}

interface RouteOptions {
  db: Kysely<Database>;
  pool: Pool;
  media: MediaStore;
  config: AppConfig;
}
/** 全部接口。能不能用由各自的 app 检查：网页的看登录（access.ts），agent 的看名单。 */
function addRoutes(app: FastifyInstance, { db, pool, media, config }: RouteOptions) {
  const runtime = config.models;
  sessionRoutes(app, { db, pool, config });
  // 不用登录时只有主人一个人，没有成员。
  if (config.needsSignIn) memberRoutes(app, { db });
  homeRoutes(app, { db, runtime });
  workRoutes(app, { db, runtime });
  archiveRoutes(app, { db });
  videoModelRoutes(app, { db, runtime });
  settingRoutes(app, { db, runtime });
  referenceRoutes(app, { db, media });
  imageRoutes(app, { db, media, runtime });
  episodeRoutes(app, { db });
  canvasRoutes(app, { db, runtime });
  shotRoutes(app, { db, runtime });
  previzRoutes(app, { db, media });
  scriptRoutes(app, { db, runtime });
  rescriptRoutes(app, { db, runtime });
  jobRoutes(app, { db, media, runtime });
  batchRoutes(app, { db, runtime });
  soundRoutes(app, { db, runtime });
  regroupRoutes(app, { db });
  heldJobRoutes(app, { db });
  voiceRoutes(app, { db, runtime });
  referenceVoiceRoutes(app, { db, media });
  recordingRoutes(app, { db, media, runtime });
  videoImportRoutes(app, { db, media });
  candidateRoutes(app, { db, runtime });
  contactSheetRoutes(app, { db, media, runtime });
  timelineRoutes(app, { db, runtime });
  finalCutRoutes(app, { db, media, runtime });
  musicRoutes(app, { db, runtime });
  songCutRoutes(app, { db, runtime });
  exportRoutes(app, { db, media, runtime });
  providerRoutes(app, { db, runtime });
  mediaRoutes(app, { db, media });
}

/** agent 用的那一份接口，只在进程里面用，不监听。 */
async function buildAgentApp(
  transaction: OneTransaction,
  options: RouteOptions,
  log: FastifyBaseLogger,
): Promise<{ agentApp: FastifyInstance; approvals: ApprovalService }> {
  const app = Fastify({
    // 每一步已经由门记了一次，里面调用了哪些接口不再记，只记出错的。
    loggerInstance: log.child({}, { level: 'warn' }),
    exposeHeadRoutes: false,
  });
  app.setErrorHandler(handleError);
  addAgentGate(app);
  addRoutes(app, options);
  const { models: runtime, appOrigin } = options.config;
  const approvals = createApprovals({ call: callerOf(app), transaction, runtime, appOrigin });
  proposalRoutes(app, { approvals });
  await app.ready();
  return { agentApp: app, approvals };
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeout.reject(new Error(`超过 ${ms} 毫秒没有回应`)), ms);
  try {
    return await Promise.race([work, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}
