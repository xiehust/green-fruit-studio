import { createDatabase } from '@green-fruit/db';
import type { Session } from 'fastify';
import { afterAll, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import { createAccount } from '../src/accounts.ts';
import { createSessionStore } from '../src/session-store.ts';

const { pool } = await createTestDatabase();
const db = createDatabase(pool);
afterAll(() => db.destroy());

const store = createSessionStore(db);
const account = await createAccount(db, {
  username: 'owner',
  password: 'correct horse battery',
  role: 'member',
});

const session = (generation: string, signedInAt: number) =>
  ({
    userId: account?.id,
    signedInAt,
    cookie: { originalMaxAge: 1000, expires: new Date(Date.now() + 60_000) },
    __fastifySessionMetadata: { generation },
  }) as unknown as Session;

const set = (id: string, value: Session) =>
  new Promise<unknown>((resolve) => store.set(id, value, resolve));
const compareAndSet = (id: string, expected: string, value: Session) =>
  new Promise<{ code?: string } | undefined>((resolve) =>
    store.compareAndSet(id, expected, value, resolve),
  );
const get = (id: string) =>
  new Promise<unknown>((resolve, reject) =>
    store.get(id, (error, value) => (error ? reject(error) : resolve(value))),
  );

test('更新会话时核对编号，已经更换的会话不会被旧请求覆盖', async () => {
  await set('one', session('new', 1));
  expect(await compareAndSet('one', 'old', session('old', 2))).toMatchObject({ code: 'ENOENT' });
  expect(await get('one')).toMatchObject({ signedInAt: 1 });
  expect(await compareAndSet('one', 'new', session('new', 3))).toBeUndefined();
  expect(await get('one')).toMatchObject({ signedInAt: 3 });
});

test('更新不存在的会话会失败，不会新建', async () => {
  expect(await compareAndSet('gone', 'x', session('x', 1))).toMatchObject({ code: 'ENOENT' });
  expect(await get('gone')).toBeNull();
});
