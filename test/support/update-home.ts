import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll } from 'vitest';
import { sha256Of } from '../../apps/cli/src/download.ts';
import { type Home, homeAt } from '../../apps/cli/src/home.ts';
import { saveSettings } from '../../apps/cli/src/settings.ts';
import { currentPlatform } from '../../apps/cli/src/tools.ts';
import { dumpFiles, dumpTables } from './dump.ts';
import { browserOf, query } from './gfs.ts';
import { test as base } from './home-test.ts';
import { buildPackage, buildWeb, downloadedFiles } from './package.ts';
import { PASSWORD } from './password.ts';
import { freePort } from './ports.ts';

const run = promisify(execFile);

export const OLD = '2000.01.01-0000-old';
export const NEW = '2000.02.02-0000-new';
export let directory: string;
/** 装好的旧版，每个用例复制一份。 */
let installed: string;
export let installer: string;
let unpacked: string;

/** 用到这个文件的测试，开始时各自打一份旧版、装好。 */
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gf-update-'));
  const web = await buildWeb(join(directory, 'web'));
  const [built, files] = await Promise.all([
    buildPackage(join(directory, 'old'), OLD, web),
    downloadedFiles(),
  ]);
  installer = built.installer;
  const user = join(directory, 'user');
  await mkdir(user);
  const install = spawn('sh', [built.installer, '--yes', '--files', files, '--username', 'owner'], {
    env: { PATH: process.env.PATH, HOME: user, SPEECH_MODELS: 'none' },
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  install.stdin.end(`${PASSWORD}\n`);
  if ((await once(install, 'close'))[0] !== 0) throw new Error('旧版没有装好');
  installed = join(user, '.green-fruit');
  unpacked = join(directory, 'unpacked');
  await mkdir(unpacked);
  await run('tar', ['-xf', built.archive, '-C', unpacked, '--strip-components', '1']);
}, 240_000);
afterAll(() => rm(directory, { recursive: true, force: true }));

/** 上一个做完了才做下一个：几份共用同样的文件，一边打包一边有别的在加名字，tar 会说文件变了。 */
let making: Promise<unknown> = Promise.resolve();
/** 新的一版：和旧的一样，只多一条迁移。change 再弄坏一点什么。不压缩，快一些。 */
export function makeNew(
  name: string,
  change: (root: string) => Promise<unknown> = async () => {},
): Promise<string> {
  const made = making.then(() => packNew(name, change));
  making = made.catch(() => {});
  return made;
}
async function packNew(name: string, change: (root: string) => Promise<unknown>): Promise<string> {
  const root = join(directory, `new-${name}`, NEW);
  await linkTree(unpacked, root);
  await put(
    join(root, 'release.json'),
    JSON.stringify({ version: NEW, platform: currentPlatform() }),
  );
  await replaceIn(
    join(root, 'packages/db/src/migrate.ts'),
    /^};$/m,
    `  '9000_new': { up: async (db) => { await sql\`alter table works add column added_by_new text\`.execute(db); } },\n};`,
  );
  await change(root);
  const archive = join(directory, `${name}.tar`);
  await run('tar', ['-cf', archive, '-C', join(root, '..'), NEW]);
  await rm(join(root, '..'), { recursive: true });
  await writeFile(`${archive}.sha256`, `${await sha256Of(archive)}  ${name}.tar\n`);
  return archive;
}
/**
 * 文件只多记一个名字，不真的复制：一份程序有近一万个文件，几个用例同时复制会把临时目录的文件数用完。所以不能在
 * 原来的位置上改，要用 put。
 */
async function linkTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  await run('cp', ['-al', `${from}/.`, to]);
}
/** 换成新的内容，别的份不受影响。 */
export async function put(path: string, content: string): Promise<void> {
  await rm(path, { force: true });
  await writeFile(path, content);
}
export async function replaceIn(path: string, from: string | RegExp, to: string) {
  const text = await readFile(path, 'utf8');
  const changed = text.replace(from, () => to);
  if (changed === text) throw new Error(`${path} 里没有要改的`);
  await put(path, changed);
}

/** 装好的旧版，端口随机，在运行。 */
export async function runningOld(parent: string): Promise<Home> {
  const home = homeAt(join(parent, '我的 studio'));
  // 数据要真的复制，程序和工具不会在原来的位置上改。
  await mkdir(home.root, { recursive: true });
  for (const name of readdirSync(installed)) {
    const [from, to] = [join(installed, name), join(home.root, name)];
    if (name === 'programs' || name === 'tools') await linkTree(from, to);
    else await cp(from, to, { recursive: true, verbatimSymlinks: true });
  }
  saveSettings(home, { port: await freePort() });
  await own(home, 'start');
  return home;
}

/** oldHome：装好的旧版，在运行。用例结束时停下。 */
export const test = base.extend<{ oldHome: () => Promise<Home> }>({
  oldHome: async ({ emptyHome }, use) => {
    const homes: Home[] = [];
    await use(async () => {
      const home = await runningOld((await emptyHome()).root);
      homes.push(home);
      return home;
    });
    for (const home of homes) await own(home, 'stop');
  },
});

/** 网页的首页换成别的。旁边有压缩好的几份，也要去掉。 */
export async function replacePage(root: string, content: string) {
  const page = join(root, 'apps/web/dist/index.html');
  for (const ending of ['.br', '.gz']) await rm(`${page}${ending}`, { force: true });
  await put(page, content);
}

/** 用装好的 gfs 命令执行，像主人一样。 */
export function startOwn(home: Home, ...args: string[]) {
  const child = spawn(join(home.root, 'bin/gfs'), args, {
    env: { PATH: process.env.PATH, HOME: '/nonexistent', SPEECH_MODELS: 'none' },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
  }
  child.stdin.end();
  return {
    child,
    finished: once(child, 'close').then(([code]) => ({ code: code as number | null, output })),
  };
}
export const tryOwn = (home: Home, ...args: string[]) => startOwn(home, ...args).finished;
export async function own(home: Home, ...args: string[]): Promise<string> {
  const { code, output } = await tryOwn(home, ...args);
  if (code !== 0) throw new Error(`gfs ${args.join(' ')} 失败了：${output}`);
  return output;
}

export const lookOf = async (home: Home) => ({
  tables: (await dumpTables((sql) => query(home, sql))).tables,
  files: await dumpFiles(home.media, (path) => path.startsWith('.')),
});
export const versionOf = (home: Home) => readlink(join(home.programs, 'current'));
/** 只剩这些，没有做到一半的东西留下。 */
export const leftIn = (home: Home) =>
  readdirSync(home.root).filter((name) => /^(data|incoming|pending|downloads)/.test(name));

export async function addWork(home: Home, name: string) {
  const browser = browserOf(home);
  await browser.signIn();
  const response = await browser.send('POST', '/api/works', {
    body: {
      requestId: crypto.randomUUID(),
      name,
      aspectRatio: '9:16',
      styleType: 'anime',
      styleDescription: '',
    },
  });
  if (response.statusCode !== 201) throw new Error(response.body);
}
