import { execFile, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { describeTools } from '@green-fruit/api/agent';
import type { AgentOverview } from '@green-fruit/shared';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import { vi } from 'vitest';
import { ask, writeMcpAnswers } from '../../../packaging/mcp-answers.ts';
import { browserOf, gfsOk, kill, pidsOf } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { startMcp } from '../../../test/support/mcp.ts';
import { agentSocketOf } from '../src/home.ts';
import { ANSWERED_VERSIONS } from '../src/mcp.ts';
import { readLocalTools, readOwnTools } from '../src/mcp-tools.ts';
import { describeNovelTools } from '../src/novel/tools.ts';

vi.setConfig({ testTimeout: 120_000 });

test('没有在运行时用的工具清单，和程序里的一样', async ({ expect }) => {
  const lines = describeTools().map((tool) => `${JSON.stringify(tool)}\n`);
  // 改了工具之后，加上 -u 执行这个文件，重新生成。
  await expect(lines.join('')).toMatchFileSnapshot('../src/agent-tools.jsonl');
  const own = describeNovelTools().map((tool) => `${JSON.stringify(tool)}\n`);
  await expect(own.join('')).toMatchFileSnapshot('../src/novel-tools.jsonl');
  // 每次对话都要带着全部说明，所以不能一直变长。
  expect(JSON.stringify(readOwnTools()).length).toBeLessThan(32_000);
});

test('先应答的那一部分不加载任何程序库，不然 Codex 等不及', async ({ expect }) => {
  const mcp = join(import.meta.dirname, '../src/mcp.ts');
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--input-type=module',
    '--eval',
    `import { registerHooks } from 'node:module';
     registerHooks({ load: (url, context, next) => (console.log(url), next(url, context)) });
     await import(${JSON.stringify(mcp)});`,
  ]);
  const loaded = stdout.trim().split('\n');
  expect(loaded.join('\n')).toContain('/apps/cli/src/mcp.ts');
  expect(loaded.filter((url) => /node_modules|packages\//.test(url))).toEqual([]);
  expect(loaded.length).toBeLessThan(20);
});

test('先应答的“你好”，和程序库自己说的一样', async ({ emptyHome, expect }) => {
  const { root } = await emptyHome();
  expect(SUPPORTED_PROTOCOL_VERSIONS).toEqual(expect.arrayContaining(ANSWERED_VERSIONS));
  // 不认识的版本不先答，由程序库商量出一个。
  const { hello: own, ...unknown } = await startMcp(root, 'codex-mcp-client', '2099-01-01');
  expect(SUPPORTED_PROTOCOL_VERSIONS).toContain(own.protocolVersion);
  expect(await unknown.tools()).not.toEqual([]);
  await unknown.leave();
  for (const protocolVersion of ANSWERED_VERSIONS) {
    const { hello, leave } = await startMcp(root, 'codex-mcp-client', protocolVersion);
    expect(hello).toEqual({ ...own, protocolVersion });
    await leave();
  }
});

test('Codex 的头两问由 mcp.sh 应答，和 Node 说的一字不差；别的写法原样交给 Node', async ({
  emptyHome,
  expect,
}) => {
  const { root } = await emptyHome();
  const source = join(import.meta.dirname, '../src');
  await writeMcpAnswers(join(source, '../../..'), join(root, 'mcp-answers'));
  copyFileSync(join(source, 'mcp.sh'), join(root, 'mcp.sh'));
  /** 说几句，返回得到的每一行。 */
  const say = async (command: string[], lines: string[]) => {
    const [file = '', ...args] = command;
    const child = spawn(file, args, {
      env: { PATH: process.env.PATH, GREEN_FRUIT_HOME: root },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    child.stdin.end(lines.map((line) => `${line}\n`).join(''));
    return (await text(child.stdout)).split('\n').slice(0, -1);
  };
  // 代替 Node：写出交给它的是哪几句。
  const handed = [
    'sh',
    '-c',
    'printf "先看 "; if [ -n "$GREEN_FRUIT_MCP_LEFT" ]; then cat <&3; else echo; fi; exec cat',
  ];
  const quick = (...lines: string[]) => say(['sh', join(root, 'mcp.sh'), ...handed], lines);

  const [discover, list] = [ask(7, 'server/discover'), ask(12, 'tools/list')];
  const own = await say([process.execPath, join(source, 'main.ts'), 'mcp'], [discover, list]);
  const [hello = '', tools = '', ...rest] = await quick(discover, list, '第三句');
  expect([hello, tools].map((line) => JSON.parse(line))).toEqual(
    own.map((line) => JSON.parse(line)),
  );
  expect(rest).toEqual(['先看 ', '第三句']);

  // Claude Code 的编号是字，旧的协议、更新的协议、顺序不一样、接着读下一页的，都不认，一个字也不变。
  const others = [
    discover.replace('"id":7', '"id":"probe-\\n1"'),
    discover.replace('2026-07-28', '2099-01-01'),
    discover.replace('server/discover', 'initialize'),
    list,
    'null',
    '%s $(id) `id` \\',
  ];
  for (const line of others) expect(await quick(line, list)).toEqual([`先看 ${line}`, list]);
  const paged = list.replace('"params":{', '"params":{"cursor":"x",');
  expect((await quick(discover, paged)).slice(1)).toEqual([`先看 ${paged}`]);
  // 没有存好的回答，或者一句都没有说。
  expect(await quick()).toEqual(['先看 ']);
  await rm(join(root, 'mcp-answers'), { recursive: true });
  expect(await quick(discover)).toEqual(['先看 ', discover]);

  // 交过去的那一句，Node 真的先应答它。
  const node = [process.execPath, join(source, 'main.ts'), 'mcp'];
  await writeMcpAnswers(join(source, '../../..'), join(root, 'mcp-answers'));
  const probe = discover.replace('"id":7', '"id":"probe"');
  const answers = await say(['sh', join(root, 'mcp.sh'), ...node], [probe, list]);
  expect(answers.map((line) => JSON.parse(line).id)).toEqual(['probe', 12]);
  // 再长也交得过去。Linux 上一个环境变量最多 128 KB，超过就启动不了。
  const long = probe.replace('codex-mcp-client', '长'.repeat(200_000));
  const same = await say(['sh', join(root, 'mcp.sh'), ...node], [long, list]);
  expect(same).toEqual(answers);
});

test('正在运行的 studio 是另一版、工具不一样时，请它重新读清单', async ({ emptyHome, expect }) => {
  const home = await emptyHome();
  const socket = agentSocketOf(home);
  mkdirSync(home.run, { recursive: true, mode: 0o700 });
  const other = { ...describeTools()[0], name: 'only_in_this_version' };
  const server = createServer((_, response) => response.end(JSON.stringify({ tools: [other] })));
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  try {
    const agent = await startMcp(home.root);
    expect((await agent.tools()).length).toBeGreaterThan(2);
    await expect.poll(() => agent.notifications).toEqual(['notifications/tools/list_changed']);
    const names = (await agent.tools()).map(({ name }) => name);
    const own = readLocalTools().map(({ name }) => name);
    expect(names).toEqual([...own, 'only_in_this_version']);
    expect(await agent.leave()).toBe(0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test.concurrent('没有装过、没有在运行时，也列得出工具，并说明怎么办', async ({
  emptyHome,
  installedHome,
  expect,
}) => {
  const nothing = await startMcp((await emptyHome()).root);
  expect(nothing.hello.instructions).toContain('start_studio');
  const names = (await nothing.tools()).map(({ name }) => name);
  expect(names).toEqual(expect.arrayContaining(['start_studio', 'studio_status', 'save_work']));
  const missing = await nothing.use('start_studio');
  expect([missing.isError, missing.text]).toEqual([true, expect.stringContaining('install.md')]);
  expect(await nothing.leave()).toBe(0);

  const home = await installedHome();
  const stopped = await startMcp(home.root);
  const refused = await stopped.use('list_works');
  expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('没有在运行')]);
  // 读小说不用 studio 在运行；安装目录里的不读。
  const novel = join(dirname(home.root), '小说.txt');
  writeFileSync(novel, '第一章 甲\n雨停了。\n第二章 乙\n天亮了。');
  const listed = await stopped.use('list_chapters', { path: novel });
  expect([listed.isError, listed.text]).toEqual([false, expect.stringContaining('一共 2 章')]);
  const own = join(home.data, '小说.txt');
  writeFileSync(own, '第一章 甲');
  expect((await stopped.use('list_chapters', { path: own })).text).toContain('这个位置不能读');
  expect(await stopped.leave()).toBe(0);
});

test.concurrent('启动 studio，做事，网页服务中途没了接着做，主人停下之后说明；走了就不算连着', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome('有 空格');
  const agent = await startMcp(home.root);
  await agent.tools();
  const started = await agent.use('start_studio');
  expect(started.text).toMatch(/http:\/\/127\.0\.0\.1:\d+/);
  // 只有这个用户能连。
  expect(statSync(home.run).mode & 0o777).toBe(0o700);
  expect(statSync(agentSocketOf(home)).mode & 0o777).toBe(0o600);
  // 两边是同一版，不用请它重新读清单。
  expect(agent.notifications).toEqual([]);

  expect((await agent.use('studio_status')).isError).toBe(false);
  const work = { name: '雨夜站台', aspectRatio: '9:16', styleType: 'anime' };
  expect((await agent.use('save_work', work)).isError).toBe(false);
  const browser = browserOf(home);
  await browser.signIn();
  const read = async () => (await browser.send('GET', '/api/agent')).json<AgentOverview>();
  expect(await read()).toMatchObject({
    connected: ['Claude Code'],
    activities: [{ summary: '新建了作品“雨夜站台”' }],
  });

  // 网页服务突然没了，由管理进程拉起来，它自己再连上。
  const { api } = pidsOf(home);
  const calls = Array.from({ length: 6 }, (_, index) =>
    agent.use('save_work', { ...work, name: `第 ${index} 部` }),
  );
  kill(api);
  const results = await Promise.all(calls);
  await expect.poll(() => pidsOf(home).api, { timeout: 30_000 }).not.toBe(api);
  const again = await expect
    .poll(async () => (await agent.use('list_works')).data, { timeout: 30_000 })
    .toMatchObject({ total: expect.any(Number) })
    .then(() => agent.use<{ works: { name: string }[] }>('list_works'));
  // 说做好了的都在，每一部只有一份。
  const names = again.data.works.map(({ name }) => name);
  for (const [index, { isError }] of results.entries()) {
    const count = names.filter((name) => name === `第 ${index} 部`).length;
    expect([index, count]).toEqual([index, isError ? expect.toBeOneOf([0, 1]) : 1]);
  }

  await expect.poll(read).toMatchObject({ connected: ['Claude Code'] });
  const other = await startMcp(home.root, 'codex-mcp-client');
  await other.use('studio_status');
  expect((await read()).connected.toSorted()).toEqual(['Claude Code', 'Codex']);
  expect(await other.leave()).toBe(0);
  await expect.poll(async () => (await read()).connected).toEqual(['Claude Code']);

  await gfsOk(home.root, ['stop']);
  expect((await agent.use('list_works')).text).toContain('没有在运行');
  expect(await agent.leave()).toBe(0);
  expect(readdirSync(home.run)).not.toContain('agent.sock');
});
