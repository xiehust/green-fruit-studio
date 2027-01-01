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
import { ENGLISH_TEXT_MAX_LENGTH } from '@green-fruit/shared';
import { afterEach, expect, test } from 'vitest';
import { readResult } from '../../../test/support/agent-result.ts';
import { readLocalTools, readOwnTools } from '../src/mcp-tools.ts';
import { runNovelTool } from '../src/novel/tools.ts';

/** 插件里写的和程序里真的有的，要一直对得上。装得上、用得起来，由 test/agents 用真的两家来查。 */
const ROOT = resolve(import.meta.dirname, '../../..');
const PLUGIN = join(ROOT, 'plugins/green-fruit');
const read = (...path: string[]) => readFileSync(join(...path), 'utf8');

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

/** SKILL.md 和它指的全部文件，写法两个 skill 都一样。 */
function readSkill(name: string) {
  const skill = join(PLUGIN, 'skills', name);
  const [, header = '', body = ''] = read(skill, 'SKILL.md').split(/^---$/m);
  const fields = [...header.matchAll(/^([a-z-]+): (.+)$/gm)].map(([, key]) => key);
  expect(fields).toEqual(['name', 'description', 'license', 'compatibility']);
  expect(header).toContain(`name: ${name}\n`);
  expect(body.length).toBeLessThan(2500);

  const references = readdirSync(join(skill, 'references'));
  const linked = [...body.matchAll(/\]\(references\/([^)]+)\)/g)].map(([, file]) => file);
  expect([...new Set(linked)].toSorted()).toEqual(references.toSorted());

  const tools = readOwnTools().map((tool) => tool.name);
  const texts = Object.fromEntries(
    references.map((file) => [file, read(skill, 'references', file)]),
  );
  const all = [body, ...Object.values(texts)].join('\n');
  const written = [...all.matchAll(/`([a-z]+(?:_[a-z]+)+|quote|generate)`/g)].map(([, one]) => one);
  // owner_words 是字段，choose_look 是 edit_breakdown 里的一种操作，都不是工具。
  const others = ['owner_words', 'choose_look'];
  expect(
    written.filter((one) => !others.includes(one ?? '') && !tools.includes(one ?? '')),
  ).toEqual([]);
  return { description: /^description: (.+)$/m.exec(header)?.[1] ?? '', body, texts };
}

test('两份 SKILL.md 都够短，只用两家都认的字段，指的文件都在，写到的工具都有', () => {
  const studio = readSkill('green-fruit-studio');
  // 要主人拍板的几件，写明怎么做。
  for (const name of [
    'confirm_breakdown',
    'approve_reference',
    'choose_candidate',
    'export_final',
  ]) {
    expect(studio.body).toContain(`\`${name}\``);
  }
  const novel = readSkill('green-fruit-novel');
  for (const { name } of readLocalTools()) {
    expect([novel.body, ...Object.values(novel.texts)].join('\n')).toContain(`\`${name}\``);
  }
  // 谁先谁后，两边都写明。
  expect(novel.description).toMatch(/漫剧 studio.*小说.*已经有剧本.*green-fruit-studio/);
  expect(studio.description).toMatch(/拆剧本.*小说.*先用 green-fruit-novel/);
});

test('主人定的禁止项写在最显眼的地方：不给镜头画开场图，不从它开始拍；例子里的英文程序收得下', () => {
  const { body, texts } = readSkill('green-fruit-studio');
  // 在第一个小标题之前就说。
  expect(body.split('\n## ')[0]).toMatch(/\*\*禁止：用图片模型给镜头画开场图，从开场图开始拍/);
  const shots = texts['shots.md'] ?? '';
  expect(shots.split('\n## ')[1]).toMatch(/^禁止：画开场图/);
  for (const file of ['stage.md', 'spending.md', 'settings.md']) {
    expect(texts[file], file).toMatch(/禁止.*开场图|开场图.*禁止/);
  }
  const examples = [...shots.matchAll(/```text\n([\s\S]*?)\n```/g)].map(([, text = '']) => text);
  expect(examples).toHaveLength(2);
  for (const text of examples) {
    expect(text.length).toBeLessThan(ENGLISH_TEXT_MAX_LENGTH);
    // 不先写景别，近景会拍成全景。
    expect(text).toMatch(/^Medium (wide )?shot\. /);
    // 除了称呼没有中文，也没有引号。
    const rest = text.replaceAll(/林晚|周野|沈青/g, '');
    expect(rest).toMatch(/^[ -~\n]+$/);
    expect(rest).not.toContain('"');
  }
});

/** 说明里的例子，照着写真的行得通。 */
test('skill 里教的剧本写法和笔记写法，程序都认得', async () => {
  const { texts } = readSkill('green-fruit-novel');
  const exampleIn = (file: string, language: string) =>
    new RegExp(`\`\`\`${language}\\n([^]*?)\`\`\``).exec(texts[file] ?? '')?.[1] ?? '';
  const directory = mkdtempSync(join(tmpdir(), 'gf-novel-skill-'));
  directories.push(directory);
  const put = (name: string, text: string) => {
    writeFileSync(join(directory, name), text);
    return join(directory, name);
  };
  const use = async (name: string, input: object) =>
    readResult<{ problems: []; scenes: object[] }>(await runNovelTool(name, input, '/nonexistent'));

  const script = await use('check_script', {
    path: put('第01集.md', exampleIn('script.md', 'text')),
  });
  expect(script.data.problems).toEqual([]);
  expect(script.data.scenes).toMatchObject([
    { location: '沈家正堂', time: '夜', speakers: { 沈砚: 2, 老管家: 1 } },
    { location: '后院', time: '夜' },
  ]);

  const notes = exampleIn('notes.md', 'markdown');
  const lines = Array.from({ length: 1310 }, () => '雨下了一整夜，他站在门口没有说话。');
  const quotes = [...notes.matchAll(/(\d+) 行“([^”]+)”/g)];
  expect(quotes.length).toBeGreaterThan(1);
  for (const [, line, words = ''] of quotes) lines[Number(line) - 1] = words;
  const checked = await use('check_notes', {
    path: put('书.txt', lines.join('\n')),
    notes: [put('笔记.md', notes)],
    from: 1203,
    to: 1310,
  });
  expect(checked.text).toBe(`1203–1310 行都有笔记，${quotes.length} 处原话都对得上。`);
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
