import { afterAll, beforeAll, expect, test } from 'vitest';
import { PASSWORD, type Studio, startStudio } from '../../../test/support/studio.ts';

let studio: Studio;
beforeAll(async () => {
  studio = await startStudio();
});
afterAll(() => studio.stop());

test('成员不能查看、新增或停用账号', async () => {
  const member = await studio.signedIn('plain', 'member');
  const target = await studio.addAccount('untouched', 'member');

  const responses = [
    await member.send('GET', '/api/members'),
    await member.send('POST', '/api/members', { body: { username: 'sneaky', password: PASSWORD } }),
    await member.send('POST', `/api/members/${target.id}/disable`),
  ];
  for (const response of responses) {
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe('forbidden');
  }
  const users = await studio.db.selectFrom('users').select(['username', 'disabled_at']).execute();
  expect(users).toContainEqual({ username: 'untouched', disabled_at: null });
  expect(users.map((user) => user.username)).not.toContain('sneaky');
});

test('管理员新增的成员能登录，角色是成员', async () => {
  const admin = await studio.signedIn('hr', 'admin');
  const created = await admin.send('POST', '/api/members', {
    body: { username: 'Newcomer', password: PASSWORD },
  });
  expect(created.statusCode).toBe(201);
  expect(created.json()).toMatchObject({ username: 'newcomer', role: 'member', disabledAt: null });
  expect(created.body).not.toContain('argon2');
  expect((await studio.browser().signIn('newcomer')).json().role).toBe('member');
});

test('新增成员时检查用户名和密码，也不能指定角色', async () => {
  const admin = await studio.signedIn('strict', 'admin');
  await studio.addAccount('taken', 'member');
  const add = async (body: unknown) => {
    const response = await admin.send('POST', '/api/members', { body });
    return [response.statusCode, response.json().error];
  };
  expect(await add({ username: 'taken', password: PASSWORD })).toEqual([409, 'username_taken']);
  expect(await add({ username: 'short', password: 'short' })).toEqual([400, 'invalid_input']);
  expect(await add({ username: '有空格 的', password: PASSWORD })).toEqual([400, 'invalid_input']);
  expect(await add({ username: 'boss', password: PASSWORD, role: 'admin' })).toEqual([
    400,
    'invalid_input',
  ]);
});

test('停用后，已登录的会话立即失效，也不能再登录', async () => {
  const admin = await studio.signedIn('closer', 'admin');
  const member = await studio.signedIn('leaving', 'member');
  expect((await member.send('GET', '/api/works')).statusCode).toBe(200);
  const cookies = Object.fromEntries(member.cookies);

  const disabled = await admin.send('POST', `/api/members/${member.account.id}/disable`);
  expect(disabled.statusCode).toBe(200);
  expect(disabled.json().disabledAt).not.toBeNull();

  const after = await studio.app.inject({ url: '/api/works', cookies });
  expect(after.statusCode).toBe(401);
  expect((await studio.browser().signIn('leaving')).statusCode).toBe(401);
  const sessions = await studio.db
    .selectFrom('sessions')
    .select('id')
    .where('user_id', '=', member.account.id)
    .execute();
  expect(sessions).toEqual([]);
});

test('就算会话记录还在，账号已停用也不能访问', async () => {
  const member = await studio.signedIn('raced', 'member');
  await studio.db
    .updateTable('users')
    .set({ disabled_at: new Date() })
    .where('id', '=', member.account.id)
    .execute();
  expect((await member.send('GET', '/api/works')).statusCode).toBe(401);
});

test('不能停用自己，把编号换成大写也不行；停用不存在的账号返回 404', async () => {
  const admin = await studio.signedIn('self', 'admin');
  for (const id of [admin.account.id, admin.account.id.toUpperCase()]) {
    const self = await admin.send('POST', `/api/members/${id}/disable`);
    expect([self.statusCode, self.json().error]).toEqual([409, 'cannot_disable_self']);
  }
  expect((await admin.send('GET', '/api/session')).statusCode).toBe(200);
  const missing = await admin.send('POST', `/api/members/${crypto.randomUUID()}/disable`);
  expect(missing.statusCode).toBe(404);
});

test('几个管理员同时互相停用，总会留下一个', async () => {
  const own = await startStudio();
  try {
    for (let round = 0; round < 5; round++) {
      // 上一轮留下的管理员不参与，先停用，保证只有这一轮的人是管理员。
      await own.db.updateTable('users').set({ disabled_at: new Date() }).execute();
      const admins = await Promise.all(
        ['a', 'b', 'c'].map((name) => own.signedIn(`round-${round}-${name}`, 'admin')),
      );
      // 每个人停用下一个人，三个请求同时发出。
      await Promise.all(
        admins.map((admin, index) => {
          const target = admins[(index + 1) % admins.length];
          return admin.send('POST', `/api/members/${target?.account.id}/disable`);
        }),
      );
      const left = await own.db
        .selectFrom('users')
        .select('id')
        .where('role', '=', 'admin')
        .where('disabled_at', 'is', null)
        .execute();
      expect(left.length).toBeGreaterThan(0);
    }
  } finally {
    await own.stop();
  }
});
