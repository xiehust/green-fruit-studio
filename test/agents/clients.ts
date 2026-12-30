import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { type Play, startFakeModel, type Turn } from './fake-model.ts';

const REPOSITORY = resolve(import.meta.dirname, '../..');
const BIN = join(import.meta.dirname, 'node_modules/.bin');

interface Client {
  /** studio 的网页上写的名字。 */
  label: string;
  vendor: 'anthropic' | 'openai';
  env: (root: string, url: string) => NodeJS.ProcessEnv;
  /** 照说明装上插件。 */
  install: (repository: string) => string[][];
  /** 说一句话。接着上次说时 again 为真。 */
  say: (text: string, again: boolean) => string[];
  prepare: (root: string, url: string) => void;
  /** 它的工具叫什么开头。 */
  toolPrefix: string;
  /** 像它平时那样读 Skill：先读 SKILL.md，再读里面指的文件。directory 是插件装到的地方。 */
  readSkill: (turn: Turn, directory: string) => Promise<string>;
  readFile: (turn: Turn, path: string) => Promise<string>;
  /** 照 docs/install.md 写的，让 studio 的工具不用每次都问。 */
  allow: (root: string) => void;
}
export type ClientName = 'claude' | 'codex';

/** Codex 没有读文件的工具，用命令读，在它的只读沙盒里。 */
async function readInSandbox(turn: Turn, path: string): Promise<string> {
  const said = await turn.own('exec_command', { cmd: `cat '${path}'` });
  if (!said.includes('exited with code 0')) throw new Error(`Codex 读不了 ${path}：${said}`);
  return said;
}

/** 两家的用法。登录和设置都放在临时目录里，不读这台机器上的。 */
export const CLIENTS: Record<ClientName, Client> = {
  claude: {
    label: 'Claude Code',
    vendor: 'anthropic',
    env: (root, url) => ({
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      ANTHROPIC_API_KEY: 'fake-not-real',
      ANTHROPIC_BASE_URL: url,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
    }),
    prepare: () => {},
    install: (repository) => [
      ['plugin', 'marketplace', 'add', repository],
      ['plugin', 'install', 'green-fruit@green-fruit'],
    ],
    say: (text, again) => [
      '-p',
      text,
      ...(again ? ['--continue'] : []),
      '--allowedTools',
      'Skill',
      'Read',
    ],
    toolPrefix: 'mcp__plugin_green-fruit_studio__',
    readSkill: async (turn, directory) => {
      await turn.own('Skill', { skill: `green-fruit:${basename(directory)}` });
      return turn.own('Read', { file_path: join(directory, 'SKILL.md') });
    },
    readFile: (turn, path) => turn.own('Read', { file_path: path }),
    allow: (root) =>
      writeFileSync(
        join(root, 'claude/settings.json'),
        JSON.stringify({
          ...JSON.parse(readFileSync(join(root, 'claude/settings.json'), 'utf8')),
          permissions: { allow: ['mcp__plugin_green-fruit_studio__*'] },
        }),
      ),
  },
  codex: {
    label: 'Codex',
    vendor: 'openai',
    env: (root) => ({ CODEX_HOME: join(root, 'codex') }),
    prepare: (root, url) =>
      writeFileSync(
        join(root, 'codex/config.toml'),
        [
          'cli_auth_credentials_store = "file"',
          'model = "fake"',
          'model_provider = "fake"',
          '[model_providers.fake]',
          'name = "fake"',
          `base_url = "${url}/v1"`,
          'wire_api = "responses"',
          '',
        ].join('\n'),
      ),
    install: (repository) => [
      ['plugin', 'marketplace', 'add', repository],
      ['plugin', 'add', 'green-fruit@green-fruit'],
    ],
    say: (text, again) => [
      'exec',
      ...(again ? ['resume', '--last'] : []),
      '--skip-git-repo-check',
      ...(again ? [] : ['-s', 'read-only']),
      text,
    ],
    toolPrefix: 'mcp__studio__',
    readSkill: (turn, directory) => readInSandbox(turn, join(directory, 'SKILL.md')),
    readFile: readInSandbox,
    allow: (root) =>
      appendFileSync(
        join(root, 'codex/config.toml'),
        [
          '',
          '[plugins."green-fruit@green-fruit".mcp_servers.studio]',
          'default_tools_approval_mode = "approve"',
          '',
        ].join('\n'),
      ),
  },
};

/** 在一个全新的家目录里装好插件，接上假的模型。userHome 里有没有 .green-fruit 由调用的人定。 */
export async function openClient(
  name: ClientName,
  root: string,
  userHome: string,
  { program = join(BIN, name), repository = REPOSITORY } = {},
) {
  const client = CLIENTS[name];
  if (!existsSync(program)) throw new Error(`没有 ${program}，先执行 npm ci --prefix test/agents`);
  const model = await startFakeModel(client.vendor);
  const work = join(root, 'work');
  for (const directory of [work, join(root, name)]) mkdirSync(directory, { recursive: true });
  client.prepare(root, model.url);
  const env = {
    PATH: process.env.PATH,
    HOME: userHome,
    TERM: 'dumb',
    LANG: 'C.UTF-8',
    // Codex 一启动就去下载官方的插件清单，用不到。
    GIT_ALLOW_PROTOCOL: 'file',
    // 像用 SSH 登录在用。
    SSH_CONNECTION: '192.0.2.1 50000 192.0.2.2 22',
    ...client.env(root, model.url),
  };
  async function run(args: string[]) {
    const child = spawn(program, args, { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk;
      });
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), 200_000);
    const [code] = await once(child, 'close');
    clearTimeout(timer);
    if (code !== 0) throw new Error(`${name} ${args[0]} 没有成功：\n${output}`);
    return output;
  }
  for (const args of client.install(repository)) await run(args);
  client.allow(root);

  const files = readdirSync(join(root, name), { recursive: true, encoding: 'utf8' });
  const skill = files.find((path) => /plugins\/cache\/.*green-fruit-studio\/SKILL\.md$/.test(path));
  if (!skill) throw new Error('插件里没有 SKILL.md');
  const directory = dirname(join(root, name, skill));

  let hasTalked = false;
  /** 读一个 skill 和它指的几个文件。 */
  const read = async (turn: Turn, name: string, references: string[]) => {
    const own = join(dirname(directory), name);
    const skill = await client.readSkill(turn, own);
    const texts: string[] = [];
    for (const file of references) {
      texts.push(await client.readFile(turn, join(own, 'references', file)));
    }
    return { skill, texts };
  };
  return {
    label: client.label,
    /** 主人的当前文件夹。 */
    work,
    vendor: client.vendor,
    toolPrefix: client.toolPrefix,
    readSkill: async (turn: Turn) => {
      const files = ['breakdown.md', 'trouble.md'];
      const { skill, texts } = await read(turn, 'green-fruit-studio', files);
      const [reference = '', trouble = ''] = texts;
      return { skill, reference, trouble };
    },
    readNovelSkill: async (turn: Turn) => {
      const { skill, texts } = await read(turn, 'green-fruit-novel', ['notes.md', 'script.md']);
      return { skill, references: texts.join('\n') };
    },
    /** 主人说一句话，假的模型照 play 做，返回 agent 最后说的。 */
    say: async (text: string, play: Play) => {
      model.play(play);
      const output = await run(client.say(text, hasTalked));
      hasTalked = true;
      if (model.problems.length > 0) throw new Error(model.problems.splice(0).join('\n'));
      return output;
    },
    /** 新开一个对话。 */
    startOver: () => {
      hasTalked = false;
    },
    stop: model.stop,
  };
}
