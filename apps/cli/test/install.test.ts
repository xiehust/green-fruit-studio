import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test as plain, vi } from 'vitest';
import { gfs, gfsOk, processesOf, query } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { PASSWORD } from '../../../test/support/password.ts';
import { type Download, download, fileNameOf } from '../src/download.ts';
import { whatFfmpegLacks } from '../src/ffmpeg.ts';
import { homeAt } from '../src/home.ts';
import { checkSocketPath } from '../src/postgres.ts';
import { isDiskFull } from '../src/problem.ts';
import { refuseRoot } from '../src/setup.ts';
import tools from '../src/tools.json' with { type: 'json' };
import {
  ensurePostgres,
  ensureSpeechModels,
  PLATFORMS,
  speechDownloadsOf,
  speechModelsOf,
} from '../src/tools.ts';

const run = promisify(execFile);
vi.setConfig({ testTimeout: 90_000 });

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gf-download-'));
});
afterAll(() => rm(directory, { recursive: true }));

const content = randomBytes(300_000);
const sha256 = createHash('sha256').update(content).digest('hex');
const quiet = { say: () => {} };

/** 只监听本机的下载网站。 */
async function website(answer: (request: IncomingMessage, response: ServerResponse) => void) {
  const ranges: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    ranges.push(request.headers.range);
    answer(request, response);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    ranges,
    file: { url: `http://127.0.0.1:${port}/tool.tar.xz`, sha256, bytes: content.length },
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

plain('下载到一半断了：说明怎么办，再执行一次接着下', async () => {
  const to = join(directory, 'resume');
  let isBroken = true;
  const site = await website((request, response) => {
    const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
    response.writeHead(from ? 206 : 200, { 'content-length': content.length - from });
    if (!isBroken) return response.end(content.subarray(from));
    response.write(content.subarray(from, 100_000), () => setTimeout(() => response.destroy(), 50));
  });
  try {
    await expect(download(site.file, to, quiet)).rejects.toThrow(/再执行一次会接着下.*--files/s);
    // 没有核对过的不会用正式的名字。
    expect(readdirSync(to)).toEqual(['tool.tar.xz.part']);
    isBroken = false;
    const path = await download(site.file, to, quiet);
    expect(site.ranges).toEqual([undefined, 'bytes=100000-']);
    expect(
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    ).toBe(sha256);
    expect(readdirSync(to)).toEqual(['tool.tar.xz']);
    // 已经有了就不再下载。
    await download(site.file, to, quiet);
    expect(site.ranges).toHaveLength(2);
  } finally {
    site.stop();
  }
});

plain('网站不支持接着下时从头下；一直没有内容时停下', async () => {
  const to = join(directory, 'restart');
  await mkdir(to);
  await writeFile(join(to, 'tool.tar.xz.part'), content.subarray(0, 5000));
  const site = await website((_request, response) => response.writeHead(200).end(content));
  await download(site.file, to, quiet);
  site.stop();
  expect(statSync(join(to, 'tool.tar.xz')).size).toBe(content.length);

  const silent = await website((_request, response) => response.writeHead(200).write('一点'));
  await expect(
    download(silent.file, join(directory, 'silent'), { ...quiet, stalledMs: 300 }),
  ).rejects.toThrow('太久没有收到内容');
  silent.stop();
});

plain('内容和写死的校验值不一样时不用它，也不留下；离线的文件也要核对', async () => {
  const to = join(directory, 'wrong');
  const site = await website((_request, response) =>
    response.writeHead(200).end(randomBytes(content.length)),
  );
  await expect(download(site.file, to, quiet)).rejects.toThrow('内容不对，已经删掉');
  expect(readdirSync(to)).toEqual([]);

  const offline = join(directory, 'offline');
  await mkdir(offline);
  await writeFile(join(offline, 'tool.tar.xz'), 'not it');
  await expect(download(site.file, to, { ...quiet, offline })).rejects.toThrow('校验值不对');
  expect(readdirSync(to)).toEqual([]);
  expect(existsSync(join(offline, 'tool.tar.xz'))).toBe(true);
  await writeFile(join(offline, 'tool.tar.xz'), content);
  const asked = site.ranges.length;
  await download(site.file, to, { ...quiet, offline });
  expect(site.ranges).toHaveLength(asked);
  site.stop();
});

plain('官方的说太忙、断了、太慢时，换下一个地址接着下；内容不对的也换，从头来', async () => {
  const good = await website((request, response) => {
    const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
    response.writeHead(from ? 206 : 200).end(content.subarray(from));
  });
  const half = content.subarray(0, 100_000);
  const cases: [string, Parameters<typeof website>[0], (string | undefined)[], string][] = [
    ['busy', (_, response) => response.writeHead(429).end(), [undefined], '网站回答 429'],
    [
      'cut',
      (_, response) =>
        response
          .writeHead(200, { 'content-length': content.length })
          .write(half, () => setTimeout(() => response.destroy(), 50)),
      ['bytes=100000-'],
      '',
    ],
    // 一直有内容，但是慢得不像话。
    [
      'slow',
      (_, response) => {
        response.writeHead(200);
        const timer = setInterval(() => response.write('慢'), 20);
        response.on('close', () => clearInterval(timer));
      },
      [expect.stringMatching(/^bytes=\d+-$/), undefined],
      '太慢，或者太久没有收到内容',
    ],
    [
      'wrong',
      (_, response) => response.end(randomBytes(content.length)),
      [undefined],
      '内容不对，已经删掉',
    ],
  ];
  for (const [name, answer, asked, why] of cases) {
    const official = await website(answer);
    const said: string[] = [];
    good.ranges.length = 0;
    const to = join(directory, `mirror-${name}`);
    const file = { ...official.file, mirrors: [good.file.url] };
    await download(file, to, { say: (text) => said.push(text), stalledMs: 300 });
    official.stop();
    expect(readdirSync(to), name).toEqual(['tool.tar.xz']);
    expect(good.ranges, name).toEqual(asked);
    expect(said.at(-1), name).toMatch(/^换一个地址下载：127\.0\.0\.1:\d+（前一个.+）$/);
    expect(said.at(-1), name).toContain(why);
  }
  good.stop();

  // 都不行时，把几个地址都写出来。
  const busy = await website((_, response) => response.writeHead(429).end());
  const file = { ...busy.file, mirrors: [`${busy.file.url}?2`] };
  await expect(download(file, join(directory, 'all-busy'), quiet)).rejects.toThrow(
    /网站回答 429.*tool\.tar\.xz\n或者 .*tool\.tar\.xz\?2/s,
  );
  // 前一个给的内容不对、已经删掉，就不能说还留着。
  const wrong = await website((_, response) => response.end(randomBytes(content.length)));
  const mixed = { ...wrong.file, mirrors: [busy.file.url] };
  const failed = await download(mixed, join(directory, 'nothing-left'), quiet).catch(String);
  expect(failed).toContain('网站回答 429。再执行一次会重新下载');
  expect(failed).not.toContain('留着');
  wrong.stop();
  busy.stop();
});

plain('四种系统都写明了从哪里下载、多大、校验值', () => {
  expect(PLATFORMS.toSorted()).toEqual(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']);
  for (const tool of Object.values(tools)) {
    expect(Object.keys(tool.files).toSorted()).toEqual(PLATFORMS.toSorted());
    for (const file of Object.values(tool.files).flat()) {
      expect(file.url).toMatch(/^https:\/\//);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.bytes).toBeGreaterThan(10_000);
      // 离线安装按文件名找，换了地址也要是同一个名字。
      for (const mirror of (file as Download).mirrors ?? []) {
        expect(mirror).toMatch(/^https:\/\//);
        expect(new URL(mirror).host).not.toBe(new URL(file.url).host);
        expect(fileNameOf({ url: mirror })).toBe(fileNameOf(file));
      }
    }
  }
});

plain('解不开的压缩包不会留下一半当成装好了', async () => {
  const home = homeAt(join(directory, 'broken'));
  const [file] = tools.postgres.files['linux-arm64'];
  const broken = { ...file, sha256 } as typeof file;
  const original = tools.postgres.files['linux-arm64'];
  tools.postgres.files['linux-arm64'] = [broken] as typeof original;
  const offline = join(directory, 'broken-files');
  await mkdir(offline);
  await writeFile(
    join(offline, new URL(broken?.url ?? '').pathname.split('/').at(-1) ?? ''),
    content,
  );
  try {
    await expect(
      ensurePostgres(home, { ...quiet, offline, platform: 'linux-arm64' }),
    ).rejects.toThrow('解不开');
    expect(readdirSync(home.tools)).toEqual([]);
  } finally {
    tools.postgres.files['linux-arm64'] = original;
  }
});

plain('用 root 时停下，说明为什么', () => {
  expect(() => refuseRoot(0)).toThrow('不要用 root 或 sudo');
  expect(() => refuseRoot(1000)).not.toThrow();
});

/** 在只对这个命令有效的用户空间里，看起来是 root。有的系统不允许，就跳过。 */
const canPretendRoot = await run('unshare', ['-Ur', 'true']).then(
  () => true,
  () => false,
);
plain(
  '听写的模型：下载不了只说一声，不算失败；下次接着来，放好之后不再下载；只想离线装的不联网',
  async () => {
    const home = homeAt(join(directory, 'speech-home'));
    const names = ['model.int8.onnx', 'tokens.txt', 'speaker.onnx'];
    let isBroken = true;
    const site = await website((request, response) => {
      if (isBroken && !request.url?.endsWith(names[0] ?? '')) response.writeHead(503).end();
      else response.end(content);
    });
    try {
      const files: Download[] = names.map((name) => ({
        ...{ ...site.file, url: site.file.url.replace('tool.tar.xz', name) },
      }));
      const said: string[] = [];
      const ensure = (options: Partial<Parameters<typeof ensureSpeechModels>[1]> = {}) =>
        ensureSpeechModels(home, { files, say: (text) => said.push(text), ...options });
      expect(await ensure({ offline: directory })).toBe(false);
      expect(site.ranges).toHaveLength(0);
      expect(await ensure()).toBe(false);
      expect(said.at(-1)).toMatch(/听写用的模型没有下载好：.*503.*别的都不影响/);
      expect(existsSync(speechModelsOf(home))).toBe(false);
      // 到时间就不等了。
      expect(await ensure({ signal: AbortSignal.abort() })).toBe(false);
      expect(said.at(-1)).toContain('等得太久，先不等了');
      isBroken = false;
      const asked = site.ranges.length;
      // 装好之后下载的目录就删掉，启动之后在另一个目录里接着下。
      await rm(home.downloads, { recursive: true, force: true });
      expect(await ensure({ directory: speechDownloadsOf(home) })).toBe(true);
      // 第一个上次已经下好。
      expect(site.ranges.length - asked).toBe(2);
      expect(readdirSync(speechModelsOf(home)).toSorted()).toEqual([
        ...['voice.onnx', 'words-tokens.txt', 'words.onnx'],
      ]);
      expect(await ensure()).toBe(true);
      expect(site.ranges.length - asked).toBe(2);
      expect(readdirSync(home.tools)).toHaveLength(1);
    } finally {
      site.stop();
    }
  },
);

test.skipIf(!canPretendRoot)('真的用 root 执行：什么都不改', async ({ installedHome }) => {
  const home = await installedHome();
  for (const command of ['setup', 'start', 'password']) {
    const failed = await run(
      'unshare',
      ['-Ur', process.execPath, 'apps/cli/src/main.ts', command],
      { env: { PATH: process.env.PATH, HOME: directory, GREEN_FRUIT_HOME: home.root } },
    ).catch((error: { stderr: string }) => error);
    expect(failed.stderr).toContain('不要用 root 或 sudo');
  }
  expect(processesOf(home.root)).toEqual([]);
});

plain('安装目录太深时，先说明，不动手', async () => {
  const deep = join(directory, '很深'.repeat(12));
  expect(() => checkSocketPath(homeAt(deep))).toThrow(/路径太长.*GREEN_FRUIT_HOME/s);
  expect(() => checkSocketPath(homeAt('/home/someone/.green-fruit'))).not.toThrow();
  const { code, output } = await gfs(deep, ['setup', '--yes', '--username', 'owner']);
  expect([code, output]).toEqual([1, expect.stringContaining('路径太长')]);
  expect(existsSync(deep)).toBe(false);
});

plain('目录里有别的东西时不往里放', async () => {
  const taken = join(directory, 'taken');
  await mkdir(taken);
  await writeFile(join(taken, 'photo.jpg'), '');
  const { code, output } = await gfs(taken, ['setup', '--yes']);
  expect([code, output]).toEqual([1, expect.stringContaining('已经有别的东西')]);
  expect(readdirSync(taken)).toEqual(['photo.jpg']);
});

test('安装中途断了，再执行一次接着装；装好之后再执行不会改掉账号和密钥', async ({ emptyHome }) => {
  const home = await emptyHome();
  // 没有给密码：数据库已经建好，账号还没有。
  const stopped = await gfs(home.root, ['setup', '--username', 'owner'], { input: '' });
  expect(stopped.code).toBe(1);
  expect(processesOf(home.root)).toEqual([]);
  const secrets = readFileSync(home.secrets, 'utf8');
  // 建数据库的途中断电，会留下没有改名的一份。
  await mkdir(`${home.database}.unfinished`);
  const again = await gfsOk(home.root, ['setup', '--username', 'owner'], {
    input: `${PASSWORD}\n`,
  });
  expect(again).toContain('账号 owner 建好了');
  expect(readFileSync(home.secrets, 'utf8')).toBe(secrets);
  expect(await gfsOk(home.root, ['setup'])).not.toContain('建好了');
  expect(readFileSync(home.secrets, 'utf8')).toBe(secrets);
  await gfsOk(home.root, ['start']);
  expect(await query(home, 'select username, role from users')).toEqual([
    { username: 'owner', role: 'admin' },
  ]);
  expect((await gfs(home.root, ['setup'])).output).toContain('请先执行 gfs stop');
});

test('主密钥不见了而数据还在：停下说明，不生成新的', async ({ installedHome }) => {
  const home = await installedHome();
  await rm(home.secrets);
  const { code, output } = await gfs(home.root, ['setup', '--yes']);
  expect([code, output]).toEqual([1, expect.stringContaining('不要重新生成')]);
  expect(existsSync(home.secrets)).toBe(false);
});

test('数据库的程序被删掉了：启动时说明怎么补，补上就能用', async ({ installedHome }) => {
  const home = await installedHome();
  const [postgres = ''] = readdirSync(home.tools).filter((name) => name.startsWith('postgres'));
  const link = await readlink(join(home.tools, postgres));
  await rm(join(home.tools, postgres));
  const { code, output } = await gfs(home.root, ['start']);
  expect([code, output]).toEqual([1, expect.stringContaining('执行 gfs setup 会补上')]);
  await symlink(link, join(home.tools, postgres));
  await gfsOk(home.root, ['start']);
});

plain('认得出磁盘满了的几种写法', () => {
  for (const error of [
    Object.assign(new Error('write'), { code: 'ENOSPC' }),
    Object.assign(new Error('could not extend file'), { code: '53100' }),
    new Error('建不了数据库：FATAL: could not write: No space left on device'),
  ]) {
    expect(isDiskFull(error)).toBe(true);
  }
  expect(isDiskFull(new Error('别的'))).toBe(false);
});

plain('认得出缺功能的 FFmpeg', async () => {
  const bin = join(directory, 'bin');
  await mkdir(bin);
  const real = (await run('which', ['ffmpeg'])).stdout.trim();
  const probe = (await run('which', ['ffprobe'])).stdout.trim();
  const fake = join(bin, 'ffmpeg');
  await writeFile(
    fake,
    `#!/bin/sh\ncase "$*" in *libx264*) echo "Unknown encoder 'libx264'" >&2; exit 1;; esac\nexec "${real}" "$@"\n`,
  );
  await chmod(fake, 0o700);
  expect(await whatFfmpegLacks({ ffmpeg: real, ffprobe: probe })).toBeNull();
  expect(await whatFfmpegLacks({ ffmpeg: fake, ffprobe: probe })).toContain('没有 libx264');
  expect(await whatFfmpegLacks({ ffmpeg: join(bin, 'none'), ffprobe: probe })).not.toBeNull();
});
