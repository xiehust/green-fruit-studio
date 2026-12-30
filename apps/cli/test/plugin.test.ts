import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describeTools } from '@green-fruit/api/agent';
import { afterEach, expect, test } from 'vitest';

/** 插件里写的和程序里真的有的，要一直对得上。装得上、用得起来，由 test/agents 用真的两家来查。 */
const ROOT = resolve(import.meta.dirname, '../../..');
const PLUGIN = join(ROOT, 'plugins/green-fruit');
const SKILL = join(PLUGIN, 'skills/green-fruit-studio');
const read = (...path: string[]) => readFileSync(join(...path), 'utf8');

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

test('SKILL.md 够短，只用两家都认的字段，指的文件都在，写到的工具都有', () => {
  const skill = read(SKILL, 'SKILL.md');
  const [, header = '', body = ''] = skill.split(/^---$/m);
  const fields = [...header.matchAll(/^([a-z-]+): (.+)$/gm)].map(([, key]) => key);
  expect(fields).toEqual(['name', 'description', 'license', 'compatibility']);
  expect(header).toContain('name: green-fruit-studio\n');
  expect(body.length).toBeLessThan(2500);

  const references = readdirSync(join(SKILL, 'references'));
  const linked = [...body.matchAll(/\]\(references\/([^)]+)\)/g)].map(([, name]) => name);
  expect([...new Set(linked)].toSorted()).toEqual(references.toSorted());

  const tools = ['start_studio', ...describeTools().map(({ name }) => name)];
  const all = [body, ...references.map((name) => read(SKILL, 'references', name))].join('\n');
  const written = [...all.matchAll(/`([a-z]+(?:_[a-z]+)+|quote|generate)`/g)].map(
    ([, name]) => name,
  );
  // owner_words 是字段，不是工具。
  const unknown = written.filter((name) => name !== 'owner_words' && !tools.includes(name ?? ''));
  expect(unknown).toEqual([]);
  // 要主人拍板的几件，写明怎么做。
  for (const name of [
    'confirm_breakdown',
    'approve_reference',
    'choose_candidate',
    'export_final',
  ]) {
    expect(body).toContain(`\`${name}\``);
  }
});

/** 安装和更新都是这一条，几处写的要一样。 */
const INSTALL_COMMAND =
  "d=$(mktemp -d) && curl -fL --proto '=https' -o $d/install.sh https://github.com/xiehust/green-fruit-studio/releases/latest/download/install.sh && sh $d/install.sh";

test('没有装、版本太旧时说明怎么办；装在默认的或者别的目录，都找得到', () => {
  const { command, args } = JSON.parse(read(PLUGIN, '.mcp.json')).mcpServers.studio;
  // Codex 不展开 ${…}，Claude Code 会，所以不能写。
  expect(args.join(' ')).not.toContain('${');
  const home = mkdtempSync(join(tmpdir(), 'gf plugin-'));
  directories.push(home);
  const run = (env: NodeJS.ProcessEnv = {}, input = '') =>
    spawnSync(command, args, {
      env: { PATH: process.env.PATH, HOME: home, ...env },
      input,
      encoding: 'utf8',
    });
  const write = (root: string, script: string) => {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/gfs'), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  };
  /** 接不上时它自己回答，好让 agent 说得出原因。 */
  const ask = () => {
    const messages = [
      { id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 'a-1', method: 'tools/list' },
      { id: 2, method: 'tools/call', params: { name: 'start_studio', arguments: {} } },
      { id: 3, method: 'resources/list' },
    ].map((one) => `${JSON.stringify({ jsonrpc: '2.0', ...one })}\n`);
    const { status, stdout, stderr } = run({}, messages.join(''));
    const answers = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(answers.map(({ id }) => id)).toEqual([0, 'a-1', 2, 3]);
    const [hello, list, called, unknown] = answers;
    expect([status, hello.result.protocolVersion]).toEqual([0, '2025-06-18']);
    expect(list.result.tools.map(({ name }: { name: string }) => name)).toEqual(['start_studio']);
    expect(unknown.error.code).toBe(-32601);
    const [{ text }] = called.result.content;
    expect([called.result.isError, stderr.trim()]).toEqual([true, text]);
    return text;
  };
  const missing = ask();
  expect(missing).toMatch(/还没有装 studio.*docs\/install\.md/);
  expect(missing).toContain(INSTALL_COMMAND);
  // 接 agent 之前的版本，没有 mcp 这个命令。
  const program = join(home, '.green-fruit/programs/current/apps/cli/src');
  mkdirSync(program, { recursive: true });
  write(join(home, '.green-fruit'), 'exit 1');
  const old = ask();
  expect(old).toMatch(/旧版/);
  expect(old).toContain(INSTALL_COMMAND);

  // 靠这个文件认出新旧，不多启动一次程序：Codex 不等启动慢的，第一句话就用不上。
  expect(existsSync(join(ROOT, 'apps/cli/src/mcp.ts'))).toBe(true);
  writeFileSync(join(program, 'mcp.ts'), '');
  for (const root of [join(home, '.green-fruit'), join(home, '别的 目录')]) {
    write(root, 'echo "$0 $*"');
  }
  expect(run().stdout).toBe(`${home}/.green-fruit/bin/gfs mcp\n`);
  expect(run({ GREEN_FRUIT_HOME: join(home, '别的 目录') }).stdout).toBe(
    `${home}/别的 目录/bin/gfs mcp\n`,
  );
});

test('安装的那一条命令：不动当前目录里原有的 install.sh，没有下载成就不执行', () => {
  const home = mkdtempSync(join(tmpdir(), 'gf install-'));
  directories.push(home);
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const run = (curl: string) => {
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\n${curl}\n`, { mode: 0o700 });
    return spawnSync('sh', ['-c', INSTALL_COMMAND], {
      cwd: home,
      env: { PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmpdir() },
      encoding: 'utf8',
    });
  };
  writeFileSync(join(home, 'install.sh'), '主人自己的');
  // 第 5 个参数是存到哪里。
  const good = run(`[ "$2 $3" = "--proto =https" ] && echo 'echo 装好了' >"$5"`);
  expect([good.status, good.stdout]).toEqual([0, '装好了\n']);
  expect(run('exit 22').status).toBe(22);
  expect(read(home, 'install.sh')).toBe('主人自己的');
});

test('网页上写的安装命令，和说明里、插件里的一致', () => {
  const guide = read(ROOT, 'docs/install.md');
  const page = read(ROOT, 'apps/web/src/agent/AgentSetup.tsx');
  const commands = [...page.matchAll(/'((?:claude|codex) plugin [^']+)'/g)].map(([, line]) => line);
  expect(commands).toHaveLength(4);
  for (const command of commands) expect(guide).toContain(command);
  for (const path of ['README.md', 'docs/install.md', 'packaging/release-notes.md']) {
    expect(read(ROOT, path)).toContain(INSTALL_COMMAND);
  }
  const market = JSON.parse(read(ROOT, '.claude-plugin/marketplace.json'));
  const plugin = JSON.parse(read(PLUGIN, '.claude-plugin/plugin.json'));
  expect(`${plugin.name}@${market.name}`).toBe('green-fruit@green-fruit');
  expect(guide).toContain('## 接上 Claude Code 或 Codex\n');
  expect(page).toContain('install.md#接上-claude-code-或-codex');
});
