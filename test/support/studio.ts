import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '@green-fruit/db';
import { createDiskMediaStore, type MediaStore } from '@green-fruit/media';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type { Role } from '@green-fruit/shared';
import { createAccount } from '../../apps/api/src/accounts.ts';
import { buildApp } from '../../apps/api/src/app.ts';
import type { AppConfig } from '../../apps/api/src/config.ts';
import { createTestDatabase } from './database.ts';
import { PASSWORD } from './password.ts';

export const ORIGIN = 'http://127.0.0.1:4100';
/** 在这个地址打开的页面发请求时，浏览器会带上的两项。 */
export const FROM_PAGE = { host: new URL(ORIGIN).host, origin: ORIGIN };
export { PASSWORD };

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
interface RequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
  ip?: string;
}

/** 启动一个连着真实数据库的接口服务，直接向它发请求，不占用端口。 */
export async function startStudio({
  config = {},
  webRoot = '/nonexistent',
  wrapMedia = (media) => media,
}: {
  config?: Partial<AppConfig>;
  webRoot?: string;
  /** 在真实的磁盘存储外面加一层，用来制造写入中断。 */
  wrapMedia?: (media: MediaStore) => MediaStore;
} = {}) {
  const { pool, connection, setAvailable } = await createTestDatabase();
  const db = createDatabase(pool);
  const logs: string[] = [];
  const mediaDirectory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
  const media = await createDiskMediaStore(mediaDirectory);
  const app = await buildApp({
    pool,
    media: wrapMedia(media),
    webRoot,
    config: {
      sessionSecret: 's'.repeat(32),
      appOrigin: ORIGIN,
      trustedProxies: [],
      needsSignIn: true,
      models: modelRuntimeFromEnv({ SECRETS_KEY: 'ab'.repeat(32) }),
      hasAgentDoor: true,
      ...config,
    },
    logStream: { write: (line) => logs.push(line) },
  });

  /** 一个浏览器：自动保存和带上 Cookie，并像浏览器一样带 Origin。 */
  function browser() {
    const cookies = new Map<string, string>();
    async function send(method: Method, url: string, { body, headers, ip }: RequestOptions = {}) {
      const response = await app.inject({
        method,
        url,
        headers: { ...FROM_PAGE, ...headers },
        cookies: Object.fromEntries(cookies),
        ...(ip ? { remoteAddress: ip } : {}),
        ...(body === undefined ? {} : { payload: body as object }),
      });
      for (const { name, value } of response.cookies) {
        if (value) cookies.set(name, value);
        else cookies.delete(name);
      }
      return response;
    }
    return {
      cookies,
      send,
      signIn: (username: string, password = PASSWORD, options: RequestOptions = {}) =>
        send('POST', '/api/session', { ...options, body: { username, password } }),
    };
  }

  async function addAccount(username: string, role: Role) {
    const account = await createAccount(db, { username, password: PASSWORD, role });
    if (!account) throw new Error(`${username} 已存在`);
    return account;
  }

  async function signedIn(username: string, role: Role) {
    const account = await addAccount(username, role);
    const client = browser();
    const response = await client.signIn(username);
    if (response.statusCode !== 200) throw new Error(`登录失败：${response.body}`);
    return { ...client, account };
  }

  return {
    app,
    db,
    pool,
    connection,
    logs,
    media,
    mediaDirectory,
    setDatabaseAvailable: setAvailable,
    browser,
    addAccount,
    signedIn,
    stop: async () => {
      await app.close();
      await pool.end();
      await rm(mediaDirectory, { recursive: true });
    },
  };
}
export type Studio = Awaited<ReturnType<typeof startStudio>>;
