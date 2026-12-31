import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { delimiter } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { readIfExists, replaceFile } from './files.ts';
import { agentSocketOf, type Home } from './home.ts';
import { DATABASE, DATABASE_USER } from './postgres.ts';
import { Problem } from './problem.ts';
import { ffmpegOf, speechModelsOf } from './tools.ts';

export const DEFAULT_PORT = 4100;

const settingsSchema = z.object({
  /** 网页的端口。第一次启动时选好，以后一直用它。 */
  port: z.number().int().min(1).max(65535).optional(),
  /**
   * 打开网页要不要登录。安装时就写下来；没有写的是有这个选项之前装的，照旧要登录。和作品一起备份、恢复。
   */
  signIn: z.boolean().optional(),
});
export type Settings = z.infer<typeof settingsSchema>;

const secretsSchema = z.object({
  /** 给登录的 Cookie 签名。 */
  sessionSecret: z.string().min(32),
  /** 主密钥，用来加密供应商的密钥。 */
  secretsKey: z.string().regex(/^[0-9a-f]{64}$/i),
});
export type Secrets = z.infer<typeof secretsSchema>;

function read<T>(path: string, schema: z.ZodType<T>): T | null {
  const content = readIfExists(path);
  if (content === null) return null;
  try {
    return schema.parse(JSON.parse(content));
  } catch {
    // 不把内容写进错误里，里面可能有密钥。
    throw new Problem(`${path} 的内容不对，可能被改过或者没有写完`);
  }
}

export const readSettings = (home: Home): Settings => read(home.settings, settingsSchema) ?? {};

export const needsSignIn = (home: Home): boolean => readSettings(home).signIn !== false;

export const saveSettings = (home: Home, settings: Settings) =>
  replaceFile(home.settings, `${JSON.stringify(settings, null, 2)}\n`);

export function readSecrets(home: Home): Secrets {
  const secrets = read(home.secrets, secretsSchema);
  if (!secrets) {
    throw new Problem(
      `找不到 ${home.secrets}。里面有主密钥，没有它就解不开已经保存的供应商密钥。请从备份里找回来，不要重新生成`,
    );
  }
  return secrets;
}

export const saveSecrets = (home: Home, secrets: Secrets) =>
  replaceFile(home.secrets, `${JSON.stringify(secrets, null, 2)}\n`);

/** 第一次安装时随机生成。已经有数据时不能生成新的，那会让保存过的密钥再也解不开。 */
export function ensureSecrets(home: Home): void {
  if (existsSync(home.secrets) || existsSync(home.database)) return void readSecrets(home);
  const random = () => randomBytes(32).toString('hex');
  saveSecrets(home, { sessionSecret: random(), secretsKey: random() });
}

/** 可以自己改的设置，和 .env.example 里的同名。别的写了也不起作用，免得改坏连接和密钥。 */
export const OPTION_NAMES = [
  'MODEL_ALLOWED_HOSTS',
  'SAND_AI_BATCH_HOURS',
  'SAND_AI_DOWNLOAD_DOMAINS',
  'MINIMAX_REQUESTS_PER_MINUTE',
  'SIMULATED_STEP_MS',
  'SPEECH_MODELS',
  // 只在测试里用：指向假的供应商服务器。
  'SAND_AI_BASE_URL',
  'SAND_AI_POLL_MS',
  'MINIMAX_CN_BASE_URL',
  'MINIMAX_INTL_BASE_URL',
] as const;
/** 用这台机器自己的 AWS 身份连接模型时要用的，例如 AWS_PROFILE。写在这里，从哪个窗口启动都一样。 */
const AWS_OPTION = /^AWS_[A-Z0-9_]+$/;

export const OPTIONS_TEMPLATE = `# studio 的可选设置，改完执行 gfs stop 再 gfs start。

# 供应商的接口地址默认只能是公网的 https 地址。要用本机或内网的模型时，在这里放行，
# 写成“主机:端口”，逗号分隔，和填写的接口地址要一致。
# MODEL_ALLOWED_HOSTS=127.0.0.1:11434

# MAGI-2 批量任务最多等多少小时，1 到 168，默认 72。
# SAND_AI_BATCH_HOURS=72

# 下载 MAGI-2 的结果时，除了官方自己的域名还允许哪些域名，逗号分隔。
# SAND_AI_DOWNLOAD_DOMAINS=files.example.com

# MiniMax 每分钟最多合成几句。不填照官方给充值用户的：国内站 20，国际站 60。
# MINIMAX_REQUESTS_PER_MINUTE=20

# 核对重说的台词要用听写的模型，约 90 MB，安装、更新和启动时自动下载。不想要时去掉前面的 #。
# SPEECH_MODELS=none

# 用这台机器的 AWS 身份连接模型时，AWS 开头的设置也可以写在这里，从哪个窗口启动都会带上。
# AWS_PROFILE=

# 模拟模型排队和生成各要多少毫秒，默认 3000。
# SIMULATED_STEP_MS=
`;

function readOptions(home: Home): Record<string, string> {
  const written = parseEnv(readIfExists(home.options) ?? '') as Record<string, string>;
  const isAllowed = (name: string) =>
    (OPTION_NAMES as readonly string[]).includes(name) || AWS_OPTION.test(name);
  return Object.fromEntries(
    Object.entries(written).filter(([name, value]) => value && isAllowed(name)),
  );
}

/** 要不要听写的模型。安装时还没有设置的文件，看终端里写的。 */
export const wantsSpeechModels = (home: Home): boolean =>
  (process.env.SPEECH_MODELS || readOptions(home).SPEECH_MODELS) !== 'none';

/**
 * 从执行命令的终端里带过去的变量，其余的都不带：里面可能有别的数据库的密码。AWS 开头的要带，用服务器自己
 * 的 AWS 身份连接模型时靠它。
 */
const PASSED =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|TMPDIR|LD_LIBRARY_PATH|SPEECH_MODELS|AWS_\w+)$/;
export const passedEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => PASSED.test(name)));

/** 接口服务和后台任务进程的环境变量。 */
export function serviceEnv(
  home: Home,
  port: number,
): { api: NodeJS.ProcessEnv; worker: NodeJS.ProcessEnv } {
  const secrets = readSecrets(home);
  const passed = passedEnv();
  const shared: NodeJS.ProcessEnv = {
    ...passed,
    ...readOptions(home),
    PATH: [ffmpegOf(home).ffmpeg.replace(/\/[^/]*$/, ''), passed.PATH].join(delimiter),
    PGHOST: home.run,
    PGUSER: DATABASE_USER,
    PGDATABASE: DATABASE,
    SECRETS_KEY: secrets.secretsKey,
    MEDIA_DIR: home.media,
  };
  return {
    api: {
      ...shared,
      // 只监听本机。别的机器要访问时，用 SSH 转发。
      HOST: '127.0.0.1',
      PORT: String(port),
      SESSION_SECRET: secrets.sessionSecret,
      SIGN_IN: needsSignIn(home) ? 'required' : 'none',
      AGENT_SOCKET: agentSocketOf(home),
    },
    worker: { ...shared, SPEECH_MODELS_DIR: speechModelsOf(home) },
  };
}
