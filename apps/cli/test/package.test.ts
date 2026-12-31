import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { ask } from '../../../packaging/mcp-answers.ts';
import { dumpFiles } from '../../../test/support/dump.ts';
import { browserOf, processesOf } from '../../../test/support/gfs.ts';
import { makeStudio0010 } from '../../../test/support/old-studio.ts';
import { buildPackage, buildWeb, downloadedFiles } from '../../../test/support/package.ts';
import { PASSWORD } from '../../../test/support/password.ts';
import { freePort } from '../../../test/support/ports.ts';
import { homeAt } from '../src/home.ts';
import { readOwnTools } from '../src/mcp-tools.ts';
import type { Latest } from '../src/releases.ts';
import { readSettings, saveSettings } from '../src/settings.ts';
import tools from '../src/tools.json' with { type: 'json' };
import { currentPlatform } from '../src/tools.ts';

const run = promisify(execFile);
// 几套一起装、一起启动。平常最长的要一分多钟，GitHub 上忙的时候整个慢到一倍半以上。
vi.setConfig({ testTimeout: 180_000 });

const PACKAGING = join(import.meta.dirname, '../../../packaging');
const VERSION = '2000.01.01-0000-test';
let directory: string;
let files: string;
let built: Awaited<ReturnType<typeof buildPackage>>;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gf-package-test-'));
  const web = await buildWeb(join(directory, 'web'));
  [built, files] = await Promise.all([
    buildPackage(join(directory, 'release'), VERSION, web, 'v1-test'),
    downloadedFiles(),
  ]);
}, 180_000);
afterAll(() => rm(directory, { recursive: true, force: true }));

interface InstallOptions {
  input?: string;
  /** 放在 PATH 最前面。 */
  bin?: string;
  installer?: string;
  /** 前面加上别的命令，例如换一个用户。 */
  wrapper?: string[];
  env?: NodeJS.ProcessEnv;
}
/** 像朋友一样执行 install.sh。家目录是空的，这个终端里的设置都不带。 */
async function install(
  user: string,
  args: string[],
  { input = '', bin, installer = built.installer, wrapper = [], env = {} }: InstallOptions = {},
) {
  await mkdir(user, { recursive: true });
  const [command = '', ...rest] = [...wrapper, 'sh', installer, ...args];
  const child = spawn(command, rest, {
    env: {
      ...{ PATH: [...(bin ? [bin] : []), process.env.PATH].join(delimiter), HOME: user },
      // 听写的模型有 90 MB，下载它另外测。写在安装时，以后启动也不下载。
      ...{ SPEECH_MODELS: 'none', ...env },
    },
    cwd: directory,
    // 没有终端，和在后台执行一样。
    detached: true,
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
  }
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const [code] = await once(child, 'close');
  return { code: code as number, output };
}

/** 一有人用就失败的下载工具，证明没有联网。 */
async function brokenNetwork(
  name: string,
  script = 'echo "不该联网" >&2; exit 7',
): Promise<string> {
  const bin = join(directory, name);
  await mkdir(bin);
  for (const tool of ['curl', 'wget']) {
    await writeFile(join(bin, tool), `#!/bin/sh\n${script}\n`);
    await chmod(join(bin, tool), 0o700);
  }
  return bin;
}

test.concurrent('离线装好，路径里有空格和中文；用自带的程序启动、打开、改成要登录、停止，只动这一个目录', async () => {
  const user = join(directory, '小 明');
  const bin = await brokenNetwork('offline-bin');
  const args = ['--yes', '--files', files];
  const { code, output } = await install(user, args, { bin });
  expect(code, output).toBe(0);
  expect(output).toContain(
    '打开网页不用登录：这台电脑上能运行程序的人和 agent，都能用它、都能批准花钱。',
  );
  expect(output).toContain('加上 --with-login，再执行一次');
  expect(output).toContain(`要把 studio 装到 ${user}/.green-fruit`);
  expect(output).toContain('许可是 PolyForm Strict 1.0.0：个人和其他非商业用途可以使用');
  expect(output).toMatch(/一共下载 0 MB，装好之后占 \d+ MB/);
  expect(output).toContain(`"${user}/.green-fruit/bin/gfs" start`);
  expect(readdirSync(user)).toEqual(['.green-fruit']);

  const home = homeAt(join(user, '.green-fruit'));
  expect(await readlink(join(home.programs, 'current'))).toBe(VERSION);
  expect(existsSync(home.downloads)).toBe(false);
  const command = join(home.root, 'bin/gfs');
  // 换一个目录、没有 Node 的终端，通过别处的链接执行。
  const link = join(directory, 'gfs-link');
  await run('ln', ['-s', command, link]);
  const env = { PATH: '/usr/bin:/bin', HOME: '/nonexistent', NODE_OPTIONS: '--require /nowhere' };
  const gfs = async (...words: string[]) => (await run(link, words, { env, cwd: '/' })).stdout;
  try {
    expect(await gfs('version')).toBe(`${VERSION}\n`);
    // 接 Codex 时，头两问由 mcp.sh 用打包时存好的应答（result 写在 id 后面的是它），说的是这一版。
    const { stdout: said } = await run(
      'sh',
      [
        '-c',
        `printf '%s\\n' "$1" "$2" | "$0" mcp`,
        link,
        ask(0, 'server/discover'),
        ask(1, 'tools/list'),
      ],
      { env },
    );
    const [hello, list] = said.trim().split('\n');
    expect(hello).toMatch(/^{"jsonrpc":"2.0","id":0,"result":{/);
    expect(hello).toContain(`"version":"${VERSION}"`);
    expect(JSON.parse(list ?? '').result.tools).toHaveLength(readOwnTools().length);
    const port = await freePort();
    expect(await gfs('start', '--port', String(port))).toContain(`http://127.0.0.1:${port}`);
    expect((await browserOf(home).send('GET', '/api/works')).statusCode).toBe(200);
    // 网页也在包里。
    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect([page.status, await page.text()]).toEqual([
      200,
      expect.stringContaining('<div id="root"'),
    ]);
    expect(await gfs('status')).toContain(`版本 ${VERSION}`);
    const switching = run('sh', ['-c', `printf '%s\\n' '${PASSWORD}' | "${link}" login on`], {
      env,
      cwd: '/',
    });
    expect((await switching).stdout).toContain('网页现在要登录');
    expect((await browserOf(home).send('GET', '/api/works')).statusCode).toBe(401);
    expect((await browserOf(home).signIn()).statusCode).toBe(200);
    for (const { command: line } of processesOf(home.root)) {
      expect(line).toMatch(/^(postgres: |\S.*\/\.green-fruit\/tools\/)/);
    }
  } finally {
    await gfs('stop');
  }
  expect(processesOf(home.root)).toEqual([]);

  // 装好之后再执行一次：什么都不改。
  const again = await install(user, [...args, '--with-login'], { bin });
  expect([again.code, again.output]).toEqual([0, expect.stringContaining('已经装好了')]);

  // 不用登录的，再装时选了要登录：停下说明，不当作做成了。装到一半断掉、还没有 gfs 的也一样。
  saveSettings(home, { ...readSettings(home), signIn: false });
  const refused = await install(user, [...args, '--with-login'], { bin });
  expect([refused.code, refused.output]).toEqual([
    1,
    expect.stringMatching(
      /--with-login 没有起作用，什么都没有改。要改成要登录，执行：\n.*gfs" login on/,
    ),
  ]);
  await rename(join(home.programs, 'current'), join(home.root, 'aside'));
  const half = await install(user, [...args, '--with-login'], { bin });
  expect([half.code, half.output]).toEqual([
    1,
    expect.stringContaining('先去掉 --with-login 再执行一次，装好之后，要改成要登录'),
  ]);
  // 上次选了要登录、这次忘了写：前面说的和后面做的一样。
  saveSettings(home, { ...readSettings(home), signIn: true });
  const forgotten = await install(user, args, { bin });
  expect([forgotten.code, forgotten.output]).toEqual([
    0,
    expect.stringContaining('打开网页要登录，最后请你设用户名和密码'),
  ]);
  expect(forgotten.output).not.toContain('不用登录');
});

test.concurrent('包里有许可证和迁移，没有测试、密钥和打包的人的名字', async () => {
  const { stdout } = await run('tar', ['-tvf', built.archive], { maxBuffer: 50 * 1024 * 1024 });
  const lines = stdout.trim().split('\n');
  expect(lines.every((line) => / 0\/0 /.test(line))).toBe(true);
  const names = lines.map((line) => line.replace(/^.*?\d\d:\d\d /, '').replace(/ -> .*/, ''));
  expect(names.every((name) => name.startsWith(`${VERSION}/`))).toBe(true);
  for (const path of [
    'LICENSE',
    'THIRD_PARTY_LICENSES',
    'release.json',
    'apps/web/dist/index.html',
    'apps/web/dist/licenses/inter-OFL.txt',
    'apps/web/dist/licenses/scripts.txt',
    'apps/web/dist/licenses/studio.txt',
    'apps/web/dist/licenses/third-party.txt',
    'packages/db/src/migrations/0001_accounts_and_works.ts',
  ]) {
    expect(names).toContain(`${VERSION}/${path}`);
  }
  const ours = names.filter((name) => !name.includes('/node_modules/'));
  expect(ours.filter((name) => /\/test\/|\.env|\.test\.ts$|\/art\//.test(name))).toEqual([]);
  expect(names.filter((name) => /node_modules\/(react|vite|typescript)\//.test(name))).toEqual([]);

  const { stdout: licenses } = await run(
    'tar',
    ['-xOf', built.archive, `${VERSION}/THIRD_PARTY_LICENSES`],
    { maxBuffer: 50 * 1024 * 1024 },
  );
  for (const name of ['fastify 5', 'pg 8', '@node-rs/argon2 ', '@img/sharp-libvips-']) {
    expect(licenses).toContain(name);
  }
  for (const text of [
    'GNU LESSER GENERAL PUBLIC LICENSE',
    'GNU GENERAL PUBLIC LICENSE',
    // 包里没有附原文，从源码里找来的。
    'Copyright (c) 2013-2016 Hannes Hörl',
    // 编在 libvips 里的，和安装时下载的。
    'Copyright (c) 2016, Alliance for Open Media',
    'PostgreSQL Global Development Group',
    // 听写的程序库，编在里面的，和安装时下载的模型。
    'Copyright (c) Microsoft Corporation',
    'speech_campplus_sv_zh_en_16k-common_advanced',
  ]) {
    expect(licenses).toContain(text);
  }
  // 字幕的字体是下载来的，不是 npm 的包。
  expect(licenses).toContain('Copyright 2014-2021 Adobe');
});

// 平常就要一分钟左右，旁边的测试多的时候会超过 90 秒。
test.concurrent('家目录是一个链接：照样装好，启动得了；删掉一部分能补上，别的一版不会混进来', {
  timeout: 180_000,
}, async () => {
  const real = join(directory, 'disk', '真的家');
  await mkdir(real, { recursive: true });
  const user = join(directory, 'linked');
  await symlink(real, user);
  const args = ['--yes', '--files', files, '--username', 'owner'];
  const { code, output } = await install(user, args, { input: `${PASSWORD}\n` });
  expect(code, output).toBe(0);
  const home = homeAt(join(user, '.green-fruit'));
  expect(home.root).toBe(join(real, '.green-fruit'));
  expect(await readlink(join(home.programs, 'current'))).toBe(VERSION);
  // 经过链接执行。
  const command = join(user, '.green-fruit/bin/gfs');
  const start = () => run(command, ['start', '--port', String(port)]);
  const port = await freePort();
  expect((await start()).stdout).toContain(`http://127.0.0.1:${port}`);
  expect((await browserOf(home).signIn()).statusCode).toBe(200);
  await run(command, ['stop']);

  await rm(join(home.root, 'bin'), { recursive: true });
  await rm(home.tools, { recursive: true });
  const newer = join(directory, 'newer.sh');
  const script = await readFile(built.installer, 'utf8');
  await writeFile(newer, script.replace(`version='${VERSION}'`, "version='2001.01.01-new'"));
  const other = await install(user, [...args, '--package', built.archive], { installer: newer });
  expect([other.code, other.output]).toEqual([
    1,
    expect.stringContaining('要先用同一版的安装包来补'),
  ]);
  const repaired = await install(user, args);
  expect(repaired.code, repaired.output).toBe(0);
  expect(repaired.output).toContain('缺了一部分，补上');
  expect((await start()).stdout).toContain(`http://127.0.0.1:${port}`);
  expect((await browserOf(home).signIn()).statusCode).toBe(200);
  await run(command, ['stop']);
  expect(processesOf(home.root)).toEqual([]);
  const newerAgain = await install(user, [...args, '--package', built.archive], {
    installer: newer,
  });
  // 交给装好的那一份去更新；压缩包其实还是同一版。
  expect(newerAgain.output).toContain(`现在就是 ${VERSION}，不用更新`);
});

test.concurrent('两个窗口同时装：一个装好，另一个说明在等什么；上次被强行结束的不挡路', async () => {
  const user = join(directory, 'twice');
  const args = ['--yes', '--files', files, '--username', 'owner'];
  const installing = join(user, '.green-fruit/installing');
  const first = install(user, args, { input: `${PASSWORD}\n` });
  await expect.poll(() => existsSync(join(installing, 'pid')), { timeout: 20_000 }).toBe(true);
  const second = await install(user, args, { input: `${PASSWORD}\n` });
  expect([second.code, second.output]).toEqual([1, expect.stringContaining('另一个窗口正在安装')]);
  const { code, output } = await first;
  expect(code, output).toBe(0);
  expect(existsSync(installing)).toBe(false);

  await rm(join(user, '.green-fruit'), { recursive: true });
  await mkdir(installing, { recursive: true });
  await writeFile(join(user, '.green-fruit/.green-fruit-home'), '');
  await writeFile(join(installing, 'pid'), '999999999');
  const again = await install(user, args, { input: `${PASSWORD}\n` });
  expect(again.code, again.output).toBe(0);
});

test.concurrent('一条命令从 Docker 版换过来：装好、搬好、启动，旧的没动', async () => {
  const user = join(directory, 'from-docker');
  const old = await makeStudio0010();
  const before = await dumpFiles(old.directory);
  const args = ['--yes', '--files', files, '--from-docker', old.directory];
  const wrong = await install(user, ['--yes', '--from-docker', directory]);
  expect([wrong.code, wrong.output]).toEqual([1, expect.stringContaining('不像是 studio 的代码')]);
  // 旧的里面少了一个文件：写明怎么办，照它说的做就能装好。
  const [gone = ''] = readdirSync(old.media).filter((name) => !name.startsWith('.'));
  await rename(join(old.media, gone), join(old.directory, 'moved'));
  const missing = await install(user, args);
  expect([missing.code, missing.output]).toEqual([1, expect.stringContaining('--ignore-missing')]);
  // 公司的网络要经过代理，代理打不开本机的地址。
  const proxy = createServer((_request, response) => response.writeHead(502).end()).listen(0);
  await once(proxy, 'listening');
  const env = { http_proxy: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` };
  const { code, output } = await install(user, [...args, '--ignore-missing'], { env });
  expect(code, output).toBe(0);
  expect(output).toContain('有 1 个图片或视频在旧的里面就找不到，没有搬');
  const started = await run(join(user, '.green-fruit/bin/gfs'), ['start'], {
    env: { PATH: process.env.PATH, HOME: user, ...env },
  });
  expect(started.stdout).toContain('studio 正在运行');
  proxy.close();
  await rename(join(old.directory, 'moved'), join(old.media, gone));
  expect(output).toContain(`把 ${old.directory} 里的作品、图片、花费和密钥搬过来，再启动`);
  expect(output).toContain('搬过来了：3 部作品');
  expect(output).toContain(`http://127.0.0.1:${old.port}`);
  const home = homeAt(join(user, '.green-fruit'));
  expect((await browserOf(home).signIn()).statusCode).toBe(200);
  // 已经有作品了，再来一次不会盖掉。
  const again = await install(user, args);
  expect([again.code, again.output]).toEqual([1, expect.stringContaining('已经有 3 部作品')]);
  await run(join(home.root, 'bin/gfs'), ['stop']);
  expect(processesOf(home.root)).toEqual([]);
  expect(await dumpFiles(old.directory)).toEqual(before);
  await old.pool.end();
  await rm(old.directory, { recursive: true });
});

test.concurrent('变量后面紧接着中文时都加上花括号：Mac 自带的 sh 会把中文当成名字的一部分', async () => {
  for (const path of ['install.sh', 'check/check.sh']) {
    const lines = (await readFile(join(PACKAGING, path), 'utf8')).split('\n');
    expect(lines.filter((line) => /\$\w+[^\0-\x7f]/.test(line))).toEqual([]);
  }
});

test.concurrent('没有同意就什么都不改', async () => {
  const user = join(directory, 'undecided');
  const { code, output } = await install(user, []);
  expect([code, output]).toEqual([1, expect.stringContaining('加上 --yes 再执行一次')]);
  expect(output).toMatch(/Node 26\S+ +下载 32 MB +来自 nodejs\.org|Node 26\S+ +下载/);
  expect(readdirSync(user)).toEqual([]);
});

test.concurrent('压缩包和 install.sh 不是一对时不用它', async () => {
  const user = join(directory, 'mismatch');
  const other = join(directory, 'other.tar.xz');
  await copyFile(built.archive, other);
  await writeFile(other, '多出来的', { flag: 'a' });
  const { code, output } = await install(user, ['--yes', '--files', files, '--package', other]);
  expect([code, output]).toEqual([1, expect.stringContaining('校验值不对，没有用它')]);
  expect(readdirSync(join(user, '.green-fruit/programs'))).toEqual([]);
  const missing = await install(user, ['--yes', '--package', '/nowhere.tar.xz']);
  expect(missing.output).toContain('找不到程序的压缩包');
});

test.concurrent('下载到一半断了，再执行一次接着下、接着装', async () => {
  const user = join(directory, 'resume');
  const [node] = tools.node.files[currentPlatform()];
  const name = node?.url.split('/').at(-1) as string;
  // 只放 PostgreSQL，Node 要下载。假的 curl 写一半就断，换了地址也连不上；第二次执行时照 -C - 接着写。
  const some = join(directory, 'only-postgres');
  await mkdir(some);
  for (const file of readdirSync(files)) {
    if (file !== name) await copyFile(join(files, file), join(some, file));
  }
  const bin = await brokenNetwork(
    'flaky-bin',
    `while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
had=$(wc -c <"$out" 2>/dev/null || echo 0)
echo "$1 $had" >>"${directory}/asked"
if [ "$had" = 0 ]; then head -c 1000000 "${join(files, name)}" >"$out"; exit 56; fi
[ -e "${directory}/online" ] || exit 7
tail -c +$((had + 1)) "${join(files, name)}" >>"$out"`,
  );
  const args = ['--yes', '--files', some, '--username', 'owner'];
  const first = await install(user, args, { bin, input: `${PASSWORD}\n` });
  expect([first.code, first.output]).toEqual([1, expect.stringContaining('再执行一次会接着下')]);
  const [mirror] = node?.mirrors ?? [];
  expect(first.output).toContain(`几个地址都一样：\n${node?.url}\n${mirror}\n`);
  await writeFile(join(directory, 'online'), '');
  const home = homeAt(join(user, '.green-fruit'));
  expect(readdirSync(home.tools)).toEqual([]);
  // 解压到一半断电留下的。
  await mkdir(join(home.programs, `${VERSION}.unfinished/apps`), { recursive: true });
  const second = await install(user, args, { bin, input: `${PASSWORD}\n` });
  expect(second.code, second.output).toBe(0);
  expect(readFileSync(join(directory, 'asked'), 'utf8')).toBe(
    `${node?.url} 0\n${mirror} 1000000\n${node?.url} 1000000\n`,
  );
  expect(readdirSync(home.programs).toSorted()).toEqual([VERSION, 'current']);
});

test.concurrent('官方的说太忙时换镜像；从镜像来的不对，也不用', async () => {
  const [node] = tools.node.files[currentPlatform()];
  const name = node?.url.split('/').at(-1) as string;
  const some = join(directory, 'only-postgres-too');
  await mkdir(some);
  for (const file of readdirSync(files)) {
    if (file !== name) await copyFile(join(files, file), join(some, file));
  }
  // 429 时 curl -f 的结果是 22。
  const fake = (mirrored: string) => `while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
case $1 in https://nodejs.org/*) exit 22 ;; esac
${mirrored} >"$out"`;
  const args = ['--yes', '--files', some, '--username', 'owner'];
  const good = await install(join(directory, 'mirrored'), args, {
    bin: await brokenNetwork('mirror-bin', fake(`cat "${join(files, name)}"`)),
    input: `${PASSWORD}\n`,
  });
  expect(good.code, good.output).toBe(0);
  expect(good.output).toContain(
    '换一个地址下载：cdn.npmmirror.com（前一个网站没有给，可能是太忙）',
  );

  const user = join(directory, 'bad-mirror');
  const bad = await install(user, args, {
    bin: await brokenNetwork('bad-mirror-bin', fake('echo bad')),
  });
  expect([bad.code, bad.output]).toEqual([1, expect.stringContaining('内容不对，已经删掉')]);

  // 反过来，官方的不对、已经删掉，镜像又太忙：不能说还留着。
  const none = await install(user, args, {
    bin: await brokenNetwork(
      'nothing-left-bin',
      `while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
case $1 in https://nodejs.org/*) echo bad >"$out" ;; *) exit 22 ;; esac`,
    ),
  });
  expect(none.output).toContain('（前一个内容不对，已经删掉）');
  expect(none.output).toContain('可能是太忙。再执行一次会重新下载');
  expect(none.output).not.toContain('留着');
  const home = homeAt(join(user, '.green-fruit'));
  expect([readdirSync(home.downloads), readdirSync(home.tools)]).toEqual([[], []]);
});

test.concurrent('只有 install.sh 时，自己下载和它一对的压缩包，核对过才用；latest.json 写的也是它', async () => {
  const name = basename(built.archive);
  const url = `https://github.com/xiehust/green-fruit-studio/releases/download/v1-test/${name}`;
  const latest = JSON.parse(
    await readFile(join(directory, 'release/latest.json'), 'utf8'),
  ) as Latest;
  const content = await readFile(built.archive);
  const sha256 = createHash('sha256').update(content).digest('hex');
  expect(latest).toEqual({
    version: VERSION,
    files: { [currentPlatform()]: { url, sha256, bytes: content.byteLength } },
  });

  const alone = join(directory, 'alone');
  await mkdir(alone);
  await copyFile(built.installer, join(alone, 'install.sh'));
  const options = { installer: join(alone, 'install.sh'), input: `${PASSWORD}\n` };
  const args = ['--yes', '--files', files, '--username', 'owner'];
  const fake = (content: string) => `while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
[ "$1" = "${url}" ] || exit 7
${content} >"$out"`;
  const user = join(directory, 'only-installer');
  const bad = await install(user, args, {
    ...options,
    bin: await brokenNetwork('bad-package-bin', fake('echo bad')),
  });
  expect([bad.code, bad.output]).toEqual([1, expect.stringContaining('内容不对，已经删掉')]);
  const home = homeAt(join(user, '.green-fruit'));
  expect([readdirSync(home.downloads), readdirSync(home.programs)]).toEqual([[], []]);

  const gone = await install(user, args, {
    ...options,
    bin: await brokenNetwork('gone-package-bin', 'printf 404; exit 22'),
  });
  expect([gone.code, gone.output]).toEqual([1, expect.stringContaining('网站说没有这个文件')]);
  expect(gone.output).not.toContain('可能是太忙');

  const good = await install(user, args, {
    ...options,
    bin: await brokenNetwork('good-package-bin', fake(`cat "${built.archive}"`)),
  });
  expect(good.code, good.output).toBe(0);
  expect(good.output).toMatch(/studio +下载 \d+ MB +来自 GitHub/);
  expect(readdirSync(home.programs).toSorted()).toEqual([VERSION, 'current']);
  expect(existsSync(home.downloads)).toBe(false);
});

test.concurrent('在别的电脑上下载齐，整个拷过来，不联网就能装；换电脑时直接用带过来的作品', async () => {
  const platform = currentPlatform();
  // FFmpeg 太大，用假的内容，校验值也换成它的。这台机器上有 FFmpeg，装的时候不会用到。
  const fake = 'not really ffmpeg';
  const check = `${createHash('sha256').update(fake).digest('hex')} ${fake.length}`;
  const ffmpeg = tools.ffmpeg.files[platform];
  const script = (await readFile(built.installer, 'utf8')).replace(
    /ffmpeg_checks='[^']*'/,
    `ffmpeg_checks='${ffmpeg.map(() => check).join(' ')}'`,
  );
  const online = join(directory, 'online-computer');
  await mkdir(online);
  const installer = join(online, 'install.sh');
  await writeFile(installer, script);
  const asked = join(directory, 'asked-for-files');
  const bin = await brokenNetwork(
    'files-bin',
    `while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
echo "$1" >>"${asked}"
case $1 in
  https://repo1.maven.org/*) printf 429; exit 22 ;;
  *green-fruit-studio/releases*) cat "${built.archive}" >"$out" ;;
  *ffmpeg* | *ffprobe*) printf %s "${fake}" >"$out" ;;
  *) cat "${files}/\${1##*/}" >"$out" ;;
esac`,
  );
  const to = join(directory, '拷过去');
  const user = join(directory, 'moving');
  for (const [args, expected] of [
    [['--download', to], '--for darwin-arm64'],
    [['--download', to, '--for', 'windows'], 'Apple 芯片的 Mac'],
    [['--for', platform], '要和 --download 一起用'],
    [['--download', to, '--for', platform === 'linux-x64' ? 'darwin-x64' : 'linux-x64'], '没有给'],
  ] as const) {
    const { code, output } = await install(user, [...args], { installer, bin });
    expect([code, output]).toEqual([1, expect.stringContaining(expected)]);
  }
  const args = ['--download', to, '--for', platform];
  const got = await install(user, args, { installer, bin });
  expect(got.code, got.output).toBe(0);
  expect(got.output).toContain('换一个地址下载：maven.aliyun.com');
  expect(got.output).toContain('执行 sh install.sh，不用联网');
  const names = [tools.node, tools.postgres, tools.ffmpeg].flatMap((tool) =>
    tool.files[platform].map(({ url }) => basename(url)),
  );
  expect(readdirSync(to).toSorted()).toEqual(
    ['install.sh', basename(built.archive), ...names].toSorted(),
  );
  // 听写的模型官方的和镜像都下载不了：只说一声，别的照样齐了。
  const other = await install(
    user,
    ['--download', join(directory, 'speechless'), '--for', platform],
    {
      ...{ installer, bin, env: { SPEECH_MODELS: '' } },
    },
  );
  expect(other.code, other.output).toBe(0);
  expect(other.output).toContain('换一个地址下载：hf-mirror.com');
  expect(other.output).toContain('听写的模型没有下载好，不影响安装');
  const whole = readdirSync(join(directory, 'speechless')).filter(
    (file) => !file.endsWith('.part'),
  );
  expect(whole).toHaveLength(names.length + 2);
  // 只下载，什么都没有装。再执行一次，下载好的不再下载。
  expect(readdirSync(user)).toEqual([]);
  const before = readFileSync(asked, 'utf8');
  expect((await install(user, args, { installer, bin })).code).toBe(0);
  expect(readFileSync(asked, 'utf8')).toBe(before);

  // 在新电脑上：不联网，不用写文件在哪里。
  const offline = { installer: join(to, 'install.sh'), bin: await brokenNetwork('moved-bin') };
  const old = homeAt(join(directory, 'old-user/.green-fruit'));
  const first = await install(join(directory, 'old-user'), ['--yes', '--username', 'owner'], {
    ...offline,
    input: `${PASSWORD}\n`,
  });
  expect(first.code, first.output).toBe(0);
  expect(first.output).toMatch(/一共下载 0 MB/);
  const usb = join(directory, 'usb');
  const { stdout } = await run(join(old.root, 'bin/gfs'), ['move', usb, '--yes']);
  const backup = /^ {2}(\/.+)$/m.exec(stdout)?.[1] ?? '';
  const wrong = await install(user, ['--yes', '--from-backup', usb], offline);
  expect([wrong.code, wrong.output]).toEqual([1, expect.stringContaining('没有 backup.json')]);
  const moved = await install(user, ['--yes', '--from-backup', backup], offline);
  expect(moved.code, moved.output).toBe(0);
  const home = homeAt(join(user, '.green-fruit'));
  try {
    expect(moved.output).toContain('恢复好了');
    expect((await browserOf(home).signIn()).statusCode).toBe(200);
    expect(existsSync(join(home.root, 'installing')) || existsSync(home.downloads)).toBe(false);
  } finally {
    await run(join(home.root, 'bin/gfs'), ['stop']);
  }
  // 已经装好的，交给它去恢复。
  const again = await install(user, ['--yes', '--from-backup', backup], offline);
  expect(again.code, again.output).toBe(0);
  expect(again.output).toContain('现在的数据不删');
});

test.concurrent('下载来的内容不对时删掉，不用它', async () => {
  const user = join(directory, 'tampered');
  const bin = await brokenNetwork(
    'tampered-bin',
    `while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done; echo bad >"$out"`,
  );
  const { code, output } = await install(user, ['--yes'], { bin });
  expect([code, output]).toEqual([1, expect.stringContaining('内容不对，已经删掉')]);
  const home = homeAt(join(user, '.green-fruit'));
  expect([readdirSync(home.downloads), readdirSync(home.tools)]).toEqual([[], []]);
});

test.concurrent('先看这台机器和目录行不行，不行就说明，什么都不改', async () => {
  const user = join(directory, 'refused');
  const deep = join(directory, '很深'.repeat(12));
  const long = await install(user, ['--yes'], { wrapper: ['env', `GREEN_FRUIT_HOME=${deep}`] });
  expect([long.code, long.output]).toEqual([1, expect.stringContaining('路径太长')]);
  const taken = join(directory, 'photos');
  await mkdir(taken);
  await writeFile(join(taken, 'a.jpg'), '');
  const full = await install(user, ['--yes'], { wrapper: ['env', `GREEN_FRUIT_HOME=${taken}`] });
  expect([full.code, full.output]).toEqual([1, expect.stringContaining('已经有别的东西')]);
  const unplugged = join(directory, 'unplugged');
  await symlink('/nonexistent/disk', unplugged);
  const gone = await install(user, ['--yes'], {
    wrapper: ['env', `GREEN_FRUIT_HOME=${join(unplugged, 'studio')}`],
  });
  expect([gone.code, gone.output]).toEqual([
    1,
    expect.stringContaining('是外接的硬盘的话，请先插上'),
  ]);
  const relative = await install(user, ['--yes'], { wrapper: ['env', 'GREEN_FRUIT_HOME=here'] });
  expect(relative.output).toContain('以 / 开头');

  const fake = async (name: string, answers: Record<string, string>) => {
    const bin = join(directory, name);
    await mkdir(bin);
    for (const [tool, script] of Object.entries(answers)) {
      await writeFile(join(bin, tool), `#!/bin/sh\n${script}\n`);
      await chmod(join(bin, tool), 0o700);
    }
    return bin;
  };
  const answers: [string, Record<string, string>, string][] = [
    ['as-root', { id: 'echo 0' }, '不要用 root 或 sudo'],
    ['old-linux', { getconf: 'echo glibc 2.26' }, '太旧：glibc 是 2.26'],
    ['alpine', { getconf: 'exit 1' }, '不是用 glibc 的'],
    [
      'bare-ubuntu',
      { ldconfig: `echo '	libstdc++.so.6 (libc6) => /x'`, 'apt-get': '' },
      'sudo apt update && sudo apt install libatomic1',
    ],
    ['windows', { uname: 'echo MINGW64_NT' }, '只支持 Mac 和 Linux'],
    ['old-mac', mac('13.4', 'arm64'), 'macOS 太旧：现在是 13.4'],
    ['mac', mac('15.2', 'x86_64'), '没有 darwin-x64 的'],
    // Apple 芯片上转译的终端，说自己是 Intel 的。
    ['rosetta', mac('15.2', 'x86_64', '1'), '没有 darwin-arm64 的'],
  ];
  for (const [name, commands, expected] of answers) {
    const { code, output } = await install(user, ['--yes'], { bin: await fake(name, commands) });
    expect([code, output], name).toEqual([1, expect.stringContaining(expected)]);
  }
  expect(readdirSync(user)).toEqual([]);
  expect(existsSync(deep)).toBe(false);
  expect(readdirSync(taken)).toEqual(['a.jpg']);
});

const mac = (version: string, machine: string, translated = '0') => ({
  uname: `[ "$1" = -m ] && echo ${machine} || echo Darwin`,
  sw_vers: `echo ${version}`,
  sysctl: `echo ${translated}`,
});

test.concurrent('--files 给的文件坏了：说是哪一个，不删它', async () => {
  const user = join(directory, 'bad-files');
  const bad = join(directory, 'bad');
  await mkdir(bad);
  for (const file of readdirSync(files)) await writeFile(join(bad, file), 'broken');
  const { code, output } = await install(user, ['--yes', '--files', bad]);
  expect(code).toBe(1);
  expect(output).toMatch(new RegExp(`${bad}/node-\\S+ 的内容不对，没有用它。请重新下载这个文件`));
  expect(output).not.toContain('换个网络');
  expect(readdirSync(bad)).toEqual(readdirSync(files));
});

test.concurrent('列出要下载哪些文件，可以在别的电脑上下载', async () => {
  const user = join(directory, 'urls');
  const { code, output } = await install(user, ['--urls'], { env: { SPEECH_MODELS: '' } });
  expect(code).toBe(0);
  const expected = Object.values(tools).flatMap((tool) => tool.files[currentPlatform()]);
  const [own, ...others] = output.trim().split('\n');
  expect(own).toMatch(/\/releases\/download\/v1-test\/green-fruit-studio-.*\.tar\.xz$/);
  expect(others).toEqual(expected.map((file) => file.url));
  expect(readdirSync(user)).toEqual([]);
});
