import { postgresConfigFromEnv } from '@green-fruit/db';
import { mediaDirectoryFromEnv } from '@green-fruit/media';
import { type ModelRuntime, modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { z } from 'zod';
import { parseTrustedProxies } from './proxy.ts';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

// .env 里留空的变量按没有设置处理。
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

const envSchema = z.object({
  HOST: optional(z.string().default('127.0.0.1')),
  PORT: optional(z.coerce.number().int().min(1).max(65535).default(4100)),
  SESSION_SECRET: z.string('缺少').min(32, '至少 32 个字符'),
  APP_ORIGIN: optional(z.url({ protocol: /^https?$/ }).optional()),
  TRUSTED_PROXIES: optional(z.string().optional()),
  SIGN_IN: optional(z.enum(['required', 'none'], '只能写 required 或 none').default('required')),
  AGENT_SOCKET: optional(z.string().startsWith('/', '要写完整的路径').optional()),
});

export interface AppConfig {
  sessionSecret: string;
  /** 浏览器里看到的地址，写操作只接受来自这里的请求。 */
  appOrigin: string;
  /** 可信的反向代理地址。空数组表示不相信任何转发头。 */
  trustedProxies: string[];
  /** 打开网页要不要登录。不用登录时只有本机能用，见 own-page.ts。 */
  needsSignIn: boolean;
  /** 真实模型的主密钥和放行的地址。 */
  models: ModelRuntime;
  /** 有没有给 agent 用的门。网页据此写不写“可以让 agent 拆”。 */
  hasAgentDoor: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    // 只报变量名和原因，不输出变量的值。
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.')}：${issue.message}`,
    );
    throw new Error(`环境变量有误，请参考 .env.example\n${problems.join('\n')}`);
  }
  const { HOST, PORT, SESSION_SECRET, APP_ORIGIN, TRUSTED_PROXIES, SIGN_IN, AGENT_SOCKET } =
    parsed.data;

  const origin = new URL(APP_ORIGIN ?? `http://127.0.0.1:${PORT}`);
  const trustedProxies = parseTrustedProxies(TRUSTED_PROXIES ?? '');

  if (origin.protocol === 'http:' && !LOOPBACK_HOSTS.has(origin.hostname)) {
    throw new Error('APP_ORIGIN 不是本机地址时必须使用 https，否则密码和会话会明文传输');
  }
  if (origin.protocol === 'https:' && trustedProxies.length === 0) {
    throw new Error('APP_ORIGIN 是 https 时必须设置 TRUSTED_PROXIES，填反向代理的地址');
  }

  if (SIGN_IN === 'none') refuseExposed({ HOST, origin, trustedProxies });

  const app: AppConfig = {
    sessionSecret: SESSION_SECRET,
    appOrigin: origin.origin,
    trustedProxies,
    needsSignIn: SIGN_IN === 'required',
    models: modelRuntimeFromEnv(env),
    hasAgentDoor: AGENT_SOCKET !== undefined,
  };
  return {
    host: HOST,
    port: PORT,
    /** 外面的 agent 从这个 Unix socket 进来。没有设置就不接 agent。 */
    agentSocket: AGENT_SOCKET ?? null,
    app,
    mediaDirectory: mediaDirectoryFromEnv(env),
    postgres: postgresConfigFromEnv(env),
  };
}

/** 不用登录时，谁打得开网页，谁就能花主人的钱。所以有一处像是给别的机器用的，就不启动。 */
function refuseExposed({
  HOST,
  origin,
  trustedProxies,
}: {
  HOST: string;
  origin: URL;
  trustedProxies: string[];
}): void {
  const exposed = [
    ...(HOST === '127.0.0.1' ? [] : [`HOST 是 ${HOST}，要是 127.0.0.1`]),
    ...(LOOPBACK_HOSTS.has(origin.hostname) && origin.protocol === 'http:'
      ? []
      : ['设了对外的地址 APP_ORIGIN']),
    ...(trustedProxies.length === 0 ? [] : ['设了反向代理 TRUSTED_PROXIES']),
  ];
  if (exposed.length === 0) return;
  throw new Error(
    `SIGN_IN=none（网页不用登录）只能在自己的电脑上用，没有启动：${exposed.join('；')}。要给别的机器用，或者用 Docker 运行，请去掉 SIGN_IN，照常登录`,
  );
}
