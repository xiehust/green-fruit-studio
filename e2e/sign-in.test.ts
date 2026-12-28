import { expect, test } from '@playwright/test';
import { createWork, signIn } from './support.ts';

test('用例以管理员打开时共用已有的会话，不重新登录，所以同时运行很多条也不会被限速', async ({
  page,
}) => {
  let attempts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/session')) attempts += 1;
  });
  await signIn(page);
  await createWork(page, '共用会话');
  expect(attempts).toBe(0);
});
