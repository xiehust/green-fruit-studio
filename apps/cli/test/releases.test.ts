import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';
import { makeNew, NEW, OLD, own, test, versionOf } from '../../../test/support/update-home.ts';
import { sha256Of } from '../src/download.ts';
import type { Home } from '../src/home.ts';
import { assetUrl, isNewer } from '../src/releases.ts';
import { currentPlatform } from '../src/tools.ts';

vi.setConfig({ testTimeout: 180_000 });

test('只有提交时间更晚的才算新，旧的和认不出的都不算', ({ expect }) => {
  const now = '2026.12.29-0347-deb8f18';
  expect(isNewer('2026.12.29-0348-aaaaaaa', now)).toBe(true);
  expect(isNewer('2027.01.01-0000-aaaaaaa', now)).toBe(true);
  for (const version of [now, '2026.12.29-0347-fffffff', '2026.12.28-2359-aaaaaaa', 'v2', '']) {
    expect(isNewer(version, now)).toBe(false);
  }
  expect(isNewer('2027.01.01-0000-aaaaaaa', '开发版')).toBe(false);
});

/** 装好的那一份执行 gfs update，GitHub 是假的：先载入一段，换掉它的 fetch，写下问过哪些地址。 */
async function updateFrom(home: Home, answers: Record<string, unknown>, ...args: string[]) {
  const fake = join(home.root, 'fake-github.mjs');
  await writeFile(
    fake,
    `import { openAsBlob } from 'node:fs';
const answers = ${JSON.stringify(answers)};
const real = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('https://')) return real(url, options);
  console.log('问了 ' + url);
  const answer = answers[url];
  const said =
    answer === undefined
      ? new Response('', { status: 404 })
      : answer.file
        ? new Response((await openAsBlob(answer.file)).stream())
        : answer.page
          ? new Response(answer.page)
          : Response.json(answer);
  return Object.defineProperty(said, 'url', { value: answer?.movedTo ?? url });
};`,
  );
  const program = join(home.programs, await versionOf(home), 'apps/cli/src/main.ts');
  const child = execFile(process.execPath, ['--import', fake, program, 'update', ...args], {
    env: { PATH: process.env.PATH, HOME: '/nonexistent', GREEN_FRUIT_HOME: home.root },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk) => {
      output += chunk;
    });
  }
  child.stdin?.end();
  const [code] = await once(child, 'close');
  return { code, output };
}
const LATEST = 'https://github.com/xiehust/green-fruit-studio/releases/latest/download/latest.json';

test('查有没有新版，下载，核对，更新；内容不对、不是从发布的地方来的都不用', async ({
  oldHome,
  expect,
}) => {
  const home = await oldHome();
  const archive = await makeNew('from-github');
  const url = assetUrl('v2', 'studio.tar');
  const file = { url, sha256: await sha256Of(archive), bytes: (await stat(archive)).size };
  const latestOf = (version: string, change = {}) => ({
    [LATEST]: { version, files: { [currentPlatform()]: { ...file, ...change } } },
  });

  const never = await updateFrom(home, {});
  expect([never.code, never.output]).toEqual([1, expect.stringContaining('还没有发布过')]);
  const same = await updateFrom(home, latestOf(OLD));
  expect([same.code, same.output]).toEqual([0, expect.stringContaining(`现在就是最新的：${OLD}`)]);
  const older = await updateFrom(home, latestOf('1999.01.01-0000-older'));
  expect(older.output).toContain('现在就是最新的');
  const checked = await updateFrom(home, latestOf(NEW), '--check');
  expect(checked.output).toContain(`有新的一版：${NEW}，现在是 ${OLD}`);
  expect(checked.output).not.toContain(url);
  const elsewhere = await updateFrom(home, latestOf(NEW, { url: 'https://example.com/a.tar' }));
  expect([elsewhere.code, elsewhere.output]).toEqual([1, expect.stringContaining('内容不对')]);
  expect(elsewhere.output).not.toContain('example.com');
  const outside = `${assetUrl('v2', '')}../../../../../other/repo/releases/download/v2/a.tar`;
  const climbed = await updateFrom(home, latestOf(NEW, { url: outside }));
  expect([climbed.code, climbed.output]).toEqual([1, expect.stringContaining('内容不对')]);
  const page = await updateFrom(home, { [LATEST]: { page: '<html>请先登录</html>' } });
  expect([page.code, page.output]).toEqual([1, expect.stringContaining('网站给的内容不对')]);
  expect(page.output).not.toContain('Unexpected token');
  const moved = await updateFrom(home, {
    [LATEST]: { ...latestOf(NEW)[LATEST], movedTo: 'http://example.com/latest.json' },
  });
  expect([moved.code, moved.output]).toEqual([1, expect.stringContaining('没有加密的地址')]);
  const wrong = await updateFrom(
    home,
    { ...latestOf(NEW, { sha256: '0'.repeat(64) }), [url]: { file: archive } },
    '--yes',
  );
  expect([wrong.code, wrong.output]).toEqual([1, expect.stringContaining('内容不对，已经删掉')]);
  // 一直没有动过，还在运行。
  expect(await own(home, 'status')).toContain(`正在运行，版本 ${OLD}`);

  const done = await updateFrom(home, { ...latestOf(NEW), [url]: { file: archive } }, '--yes');
  expect(done.code, done.output).toBe(0);
  expect(done.output).toContain(`更新好了，现在是 ${NEW}`);
  expect(await own(home, 'status')).toContain(`正在运行，版本 ${NEW}`);
  expect(existsSync(home.downloads) ? readdirSync(home.downloads) : []).toEqual([]);
});
