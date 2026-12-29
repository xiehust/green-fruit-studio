import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  // 要主人拍板的三件，写明怎么做。
  for (const name of ['confirm_breakdown', 'approve_reference', 'choose_candidate']) {
    expect(body).toContain(`\`${name}\``);
  }
});

test('没有装 studio 时说明去哪里装；装在默认的或者别的目录，都找得到', () => {
  const { command, args } = JSON.parse(read(PLUGIN, '.mcp.json')).mcpServers.studio;
  // Codex 不展开 ${…}，Claude Code 会，所以不能写。
  expect(args.join(' ')).not.toContain('${');
  const home = mkdtempSync(join(tmpdir(), 'gf plugin-'));
  directories.push(home);
  const run = (env: NodeJS.ProcessEnv = {}) =>
    spawnSync(command, args, {
      env: { PATH: process.env.PATH, HOME: home, ...env },
      encoding: 'utf8',
    });
  const missing = run();
  expect([missing.status, missing.stdout]).toEqual([1, '']);
  expect(missing.stderr).toContain('docs/install.md');

  for (const root of [join(home, '.green-fruit'), join(home, '别的 目录')]) {
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin/gfs'), `#!/bin/sh\necho "$0 $*"\n`, { mode: 0o700 });
  }
  expect(run().stdout).toBe(`${home}/.green-fruit/bin/gfs mcp\n`);
  expect(run({ GREEN_FRUIT_HOME: join(home, '别的 目录') }).stdout).toBe(
    `${home}/别的 目录/bin/gfs mcp\n`,
  );
});

test('网页上写的安装命令，和说明里、插件里的一致', () => {
  const guide = read(ROOT, 'docs/install.md');
  const page = read(ROOT, 'apps/web/src/agent/AgentSetup.tsx');
  const commands = [...page.matchAll(/'((?:claude|codex) plugin [^']+)'/g)].map(([, line]) => line);
  expect(commands).toHaveLength(4);
  for (const command of commands) expect(guide).toContain(command);
  const market = JSON.parse(read(ROOT, '.claude-plugin/marketplace.json'));
  const plugin = JSON.parse(read(PLUGIN, '.claude-plugin/plugin.json'));
  expect(`${plugin.name}@${market.name}`).toBe('green-fruit@green-fruit');
  expect(guide).toContain('## 接上 Claude Code 或 Codex\n');
  expect(page).toContain('install.md#接上-claude-code-或-codex');
});
