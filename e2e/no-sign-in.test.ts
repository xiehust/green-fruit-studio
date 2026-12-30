/// <reference lib="dom" />
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { OPEN } from './studios.ts';
import { createWork } from './support.ts';

/** 别人的域名，指向这台电脑，和“DNS 重新绑定”时一样。 */
const EVIL = 'evil.test';
test.use({
  baseURL: OPEN.url,
  storageState: { cookies: [], origins: [] },
  launchOptions: { args: [`--host-resolver-rules=MAP ${EVIL} 127.0.0.1`] },
});
const { port: studioPort } = new URL(OPEN.url);

test('打开就能用：没有登录页、退出和成员，做的都存得下', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
  for (const color of THEMES) {
    const button = page.getByRole('button', {
      name: color === 'light' ? '换成浅色' : '换成深色',
    });
    if (await button.isVisible()) await button.click();
    await checkAccessibility(color)(page, `首页，不用登录，${color}`);
  }
  const rail = page.getByRole('navigation', { name: '主导航' });
  await expect(rail.getByRole('link', { name: '成员' })).toHaveCount(0);
  await expect(rail.getByRole('button', { name: /^账号/ })).toHaveCount(0);
  await rail.getByRole('link', { name: '关于' }).click();
  await expect(page.getByRole('heading', { name: '关于' })).toBeVisible();
  await expect(page.getByText('退出')).toHaveCount(0);
  await page.goto('/members');
  await expect(page.getByRole('heading', { name: '没有这个页面' })).toBeVisible();
  // 只有管理员能打开的也能打开。
  await page.goto('/models/text');
  await expect(page.getByRole('heading', { level: 1, name: '模型' })).toBeVisible();

  await page.goto('/works');
  await createWork(page, '不用登录也能做');
  await page.reload();
  await expect(page.getByRole('heading', { name: '不用登录也能做' })).toBeVisible();
  expect(await page.context().cookies()).toEqual([]);
});

test('命令行里改成不用登录之前就开着的网页，点“退出”之后也变成不用登录的样子', async ({ page }) => {
  await page.route(
    '**/api/session',
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), needsSignIn: true } });
    },
    { times: 1 },
  );
  await page.goto('/');
  const rail = page.getByRole('navigation', { name: '主导航' });
  await rail.getByRole('button', { name: /^账号/ }).click();
  await page.getByRole('menuitem', { name: '退出' }).click();
  await expect(rail.getByRole('link', { name: '关于' })).toBeVisible();
  await expect(rail.getByRole('button', { name: /^账号/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
});

/** 别的网站的网页，放在这台电脑的另一个端口上。 */
async function serveEvilPage() {
  const server = createServer((_request, response) =>
    response
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<!doctype html><title>别的网站</title><a href="${OPEN.url}/works">去看</a>
        <iframe name="hidden"></iframe>`),
  ).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return { port, stop: () => server.close() };
}

/** 在这个网页里，把能想到的读、嵌和触发都试一遍，返回有没有哪一样成了。 */
const attack = (page: Page, studio: string) =>
  page.evaluate(
    async ({ target, id }) => {
      const media = `${target}/api/media/${id}`;
      const embed = (tag: 'img' | 'video' | 'script' | 'iframe', src: string) =>
        new Promise<string>((resolve) => {
          const element = document.createElement(tag);
          for (const event of ['load', 'loadeddata']) {
            element.addEventListener(event, () => resolve('读到了'));
          }
          element.addEventListener('error', () => resolve('没有'));
          element.src = src;
          document.body.append(element);
        });
      const read = (init: RequestInit) =>
        fetch(`${target}/api/works`, init).then(
          async (response) =>
            response.type === 'opaque' ? '看不见' : `读到了 ${await response.text()}`,
          () => '没有',
        );
      const listen = () =>
        new Promise<string>((resolve) => {
          const source = new EventSource(`${target}/api/changes`);
          source.addEventListener('message', () => resolve('读到了'));
          source.addEventListener('error', () => resolve('没有'));
        });
      const work = {
        requestId: id,
        name: '别人建的',
        aspectRatio: '9:16',
        styleType: 'anime',
        styleDescription: '',
      };
      const form = document.createElement('form');
      form.method = 'post';
      form.enctype = 'text/plain';
      form.action = `${target}/api/works`;
      form.target = 'hidden';
      const field = document.createElement('input');
      field.name = JSON.stringify(work).slice(0, -1);
      field.value = '}';
      form.append(field);
      document.body.append(form);
      form.submit();
      navigator.sendBeacon(`${target}/api/samples`);
      // 放进框里的不管成不成都会触发 load，所以只看下面记下的回答。
      const frames = [embed('iframe', `${target}/`), embed('iframe', `${target}/api/works`)];
      const results = {
        读: await read({}),
        '读，不看回答': await read({ mode: 'no-cors' }),
        写: await read({ method: 'POST', body: JSON.stringify(work), mode: 'no-cors' }),
        图片: await embed('img', media),
        小图: await embed('img', `${media}/thumbnail?width=320`),
        视频: await embed('video', media),
        当成脚本: await embed('script', `${target}/api/works`),
        网页的脚本: await embed('script', `${target}/`),
        一直开着的连接: await listen(),
      };
      await Promise.all(frames);
      return results;
    },
    { target: studio, id: crypto.randomUUID() },
  );

for (const [what, host] of [
  ['别的网站', EVIL],
  ['本机别的端口上的网页', '127.0.0.1'],
] as const) {
  test(`${what}读不到、嵌不进、也不能让 studio 做事；从那里点链接过来照样打开`, async ({
    page,
  }) => {
    const evil = await serveEvilPage();
    const answers: (number | string | undefined)[] = [];
    page.on('response', (response) => {
      if (response.url().startsWith(OPEN.url)) answers.push(response.status());
    });
    page.on('requestfailed', (request) => {
      if (request.url().startsWith(OPEN.url)) answers.push(request.failure()?.errorText);
    });
    await page.goto(`http://${host}:${evil.port}/`);
    const results = await attack(page, OPEN.url);
    expect(results).toEqual({
      读: '没有',
      '读，不看回答': expect.stringMatching(/^(没有|看不见)$/),
      写: expect.stringMatching(/^(没有|看不见)$/),
      图片: '没有',
      小图: '没有',
      视频: '没有',
      当成脚本: '没有',
      网页的脚本: '没有',
      一直开着的连接: '没有',
    });
    // 请求真的到了 studio：它回答了拒绝，或者回答里写着不给别的网站用，浏览器照着拦下，不是碰巧没有发。
    const refused = answers.filter((one) => one === 403 || /BLOCKED_BY_RESPONSE/.test(String(one)));
    expect(refused.length).toBeGreaterThan(8);
    expect(answers.filter((one) => typeof one === 'number' && one !== 403)).toEqual([]);
    const works = await page.request.get(`${OPEN.url}/api/works`);
    expect((await works.json()).map(({ name }: { name: string }) => name)).not.toContain(
      '别人建的',
    );

    await page.getByRole('link', { name: '去看' }).click();
    await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
    evil.stop();
  });
}

test('别人的域名指回这台电脑，浏览器当成同一个网站，还是什么都读不到', async ({ page }) => {
  const disguised = `http://${EVIL}:${studioPort}`;
  const opened = await page.goto(`${disguised}/`);
  expect(opened?.status()).toBe(403);
  const answers = await page.evaluate(async () => {
    const headers = { 'content-type': 'application/json' };
    const tries = await Promise.all([
      fetch('/api/works'),
      fetch('/api/changes'),
      fetch('/api/model-settings'),
      fetch('/assets/anything.js'),
      fetch('/api/works', { method: 'POST', headers, body: '{}' }),
    ]);
    return tries.map(({ status, type }) => [status, type]);
  });
  // 内容给了它，只是那是一句拒绝。
  expect(answers).toEqual(Array.from({ length: 5 }, () => [403, 'basic']));
});
