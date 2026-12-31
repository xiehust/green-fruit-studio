import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs, promisify } from 'node:util';
import { assetUrl, type Latest } from '../apps/cli/src/releases.ts';
import tools from '../apps/cli/src/tools.json' with { type: 'json' };
import { currentPlatform, PLATFORMS, type Platform } from '../apps/cli/src/tools.ts';
import { collectLicenses } from './licenses.ts';
import { writeMcpAnswers } from './mcp-answers.ts';

/**
 * 打出发给别人的包：npm run package。
 *
 * 平常只打现在这种系统用的；后面写上系统的名字可以打别的，写 all 打全部四种。结果放在 release 里：每种系统
 * 一个压缩包，加一个 install.sh，里面写死了每个压缩包的校验值。
 */
const ROOT = resolve(import.meta.dirname, '..');
const NAME = 'green-fruit-studio';
const run = promisify(execFile);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: join(ROOT, 'release') },
    /** 发布用的标签，例如 v2026.12.30。写了，install.sh 就能自己从那里下载压缩包。 */
    tag: { type: 'string' },
    /** 只在测试更新时用。 */
    version: { type: 'string' },
    /** 已经构建好的网页放在哪里，不写就现在构建。 */
    web: { type: 'string' },
  },
});

function chosenPlatforms(): Platform[] {
  if (positionals.length === 0) return [currentPlatform()];
  if (positionals.includes('all')) return PLATFORMS;
  return positionals.map((name) => {
    const found = PLATFORMS.find((one) => one === name);
    if (!found) throw new Error(`没有 ${name} 这种系统，可以写 ${PLATFORMS.join('、')} 或 all`);
    return found;
  });
}

const git = async (...args: string[]) => (await run('git', args, { cwd: ROOT })).stdout.trim();

/** 例如 2026.12.29-0347-deb8f18：提交的时间（UTC）和编号。有没提交的改动时写明。 */
async function readVersion(): Promise<string> {
  if (values.version) return values.version;
  const [seconds, commit] = (await git('log', '-1', '--format=%ct %h')).split(' ');
  const [, day = '', hour = '', minute = ''] =
    /^(\S+)T(\d\d):(\d\d)/.exec(new Date(Number(seconds) * 1000).toISOString()) ?? [];
  const isModified = (await git('status', '--porcelain')) !== '';
  return `${day.replaceAll('-', '.')}-${hour}${minute}-${commit}${isModified ? '-modified' : ''}`;
}

/** 执行一条命令，输出直接显示出来。 */
async function show(command: string, args: string[], cwd: string): Promise<void> {
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error(`${command} ${args[0]} 失败了，退出码 ${code}`);
}

/** 运行时要的源码。测试、画插画的程序和界面的源码都不带。 */
async function copySources(stage: string): Promise<void> {
  const files =
    // 新写的、还没有提交的也算，不然打出来的缺文件，装好之后一启动就出错。
    (await git('ls-files', '--cached', '--others', '--exclude-standard', 'apps', 'packages')).split(
      '\n',
    );
  const wanted = files.filter((path) =>
    /^(apps\/(api|worker|cli)|packages\/[^/]+)\/(src|assets)\//.test(path),
  );
  const manifests = files.filter((path) => /^(apps|packages)\/[^/]+\/package\.json$/.test(path));
  for (const path of [
    ...wanted,
    ...manifests,
    'package.json',
    'package-lock.json',
    '.npmrc',
    'LICENSE',
  ]) {
    await mkdir(dirname(join(stage, path)), { recursive: true });
    await cp(join(ROOT, path), join(stage, path));
  }
  await cp(values.web ?? join(ROOT, 'apps/web/dist'), join(stage, 'apps/web/dist'), {
    recursive: true,
  });
}

/** 装这种系统用的依赖。带编译好的文件的包，每种系统各有一个，照系统挑。 */
async function installDependencies(stage: string, platform: Platform): Promise<void> {
  const [os = '', cpu = ''] = platform.split('-');
  await run(
    'npm',
    [
      ...['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'],
      ...['-w', 'apps/api', '-w', 'apps/worker', '-w', 'apps/cli'],
      ...[`--os=${os}`, `--cpu=${cpu}`, ...(os === 'linux' ? ['--libc=glibc'] : [])],
    ],
    { cwd: stage },
  );
  const modules = join(stage, 'node_modules');
  // 界面已经构建好了，它的源码包不带。
  for (const path of ['.bin', '.package-lock.json', '@green-fruit/web']) {
    await rm(join(modules, path), { recursive: true, force: true });
  }
  await rm(join(stage, 'apps/web/package.json'));
  await rm(join(stage, 'package-lock.json'));
  await rm(join(stage, '.npmrc'));
  // 只在开发时有用的：类型说明和调试用的对照表。
  for (const path of await readdir(modules, { recursive: true })) {
    if (/\.(map|d\.[mc]?ts)$/.test(path)) await rm(join(modules, path), { recursive: true });
  }
  await checkNativePackages(modules, platform);
}

/** 少了这种系统的，装好之后一启动就出错；多了别的系统的，白占地方。 */
async function checkNativePackages(modules: string, platform: Platform): Promise<void> {
  const libc = platform.startsWith('linux') ? '-gnu' : '';
  const expected = [
    `@img/sharp-${platform}`,
    `@img/sharp-libvips-${platform}`,
    `@node-rs/argon2-${platform}${libc}`,
  ];
  const sherpa = (await readdir(modules)).filter((name) => /^sherpa-onnx-(?!node$)/.test(name));
  if (sherpa.join() !== `sherpa-onnx-${platform}`) {
    throw new Error(`${platform} 的听写程序库不对，实际是 ${sherpa}`);
  }
  const present = (
    await Promise.all(
      ['@img', '@node-rs'].map(async (scope) =>
        (await readdir(join(modules, scope))).map((name) => `${scope}/${name}`),
      ),
    )
  )
    .flat()
    .filter((name) => /-(darwin|linux|win32|wasm|freebsd|android)/.test(name));
  if (present.toSorted().join() !== expected.toSorted().join()) {
    throw new Error(`${platform} 的依赖不对，应该有 ${expected}，实际是 ${present}`);
  }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

interface Built {
  file: string;
  sha256: string;
  bytes: number;
  installedKb: number;
}

async function build(platform: Platform, version: string, out: string): Promise<Built> {
  const work = await mkdtemp(join(tmpdir(), 'gf-package-'));
  try {
    // 压缩包里最外面的一层就是版本号，解开之后直接放进 programs。
    const stage = join(work, version);
    await mkdir(stage);
    await copySources(stage);
    await installDependencies(stage, platform);
    const licenses = collectLicenses(join(stage, 'node_modules'), platform);
    await writeFile(join(stage, 'THIRD_PARTY_LICENSES'), licenses);
    // 网页的“关于”里打开的是这一份。
    await writeFile(join(stage, 'apps/web/dist/licenses/third-party.txt'), licenses);
    await writeFile(
      join(stage, 'release.json'),
      `${JSON.stringify({ version, platform }, null, 2)}\n`,
    );
    // 要在写好版本号之后。
    await writeMcpAnswers(stage, join(stage, 'apps/cli/src/mcp-answers'));
    const file = `${NAME}-${version}-${platform}.tar.xz`;
    const target = join(out, file);
    // 不带打包的人的用户名。
    await run('tar', [
      ...['-cJf', `${target}.part`, '--owner=0', '--group=0', '--numeric-owner', '--sort=name'],
      ...['-C', work, version],
    ]);
    await rename(`${target}.part`, target);
    const { stdout } = await run('du', ['-sk', stage]);
    const sha256 = await sha256Of(target);
    await writeFile(`${target}.sha256`, `${sha256}  ${file}\n`);
    return {
      file,
      sha256,
      bytes: (await stat(target)).size,
      installedKb: Number.parseInt(stdout, 10),
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** 写进 install.sh 的一段：每种系统要用的文件、大小和校验值。 */
function describe(platform: Platform, built: Built): string {
  const urls = (tool: keyof typeof tools) => tools[tool].files[platform];
  const os = platform.startsWith('linux') ? 'linux' : 'darwin';
  const kb = (tool: keyof typeof tools) => tools[tool].installedMegabytes[os] * 1024;
  const [node] = urls('node');
  const [postgres] = urls('postgres');
  const sum = urls('ffmpeg').reduce((total, one) => total + one.bytes, 0);
  const settings = {
    package_file: built.file,
    package_url: values.tag ? assetUrl(values.tag, built.file) : '',
    package_sha256: built.sha256,
    package_bytes: built.bytes,
    package_kb: built.installedKb,
    node_url: node?.url,
    node_mirrors: tools.node.files[platform][0]?.mirrors.join(' '),
    node_sha256: node?.sha256,
    node_bytes: node?.bytes,
    node_kb: kb('node'),
    postgres_url: postgres?.url,
    postgres_mirrors: tools.postgres.files[platform][0]?.mirrors.join(' '),
    postgres_sha256: postgres?.sha256,
    postgres_bytes: postgres?.bytes,
    postgres_kb: kb('postgres'),
    ffmpeg_urls: urls('ffmpeg')
      .map((one) => one.url)
      .join(' '),
    // 和 ffmpeg_urls 一一对应：校验值，大小。
    ffmpeg_checks: urls('ffmpeg')
      .map((one) => `${one.sha256} ${one.bytes}`)
      .join(' '),
    ffmpeg_bytes: sum,
    ffmpeg_kb: kb('ffmpeg'),
    // 听写的模型：没有下载成也照样装好，由装好的程序去下载。
    speech_urls: urls('speech')
      .map((one) => one.url)
      .join(' '),
    speech_checks: urls('speech')
      .map((one) => `${one.sha256} ${one.bytes}`)
      .join(' '),
    speech_bytes: urls('speech').reduce((total, one) => total + one.bytes, 0),
    speech_kb: kb('speech'),
  };
  const lines = Object.entries(settings).map(([name, value]) => `      ${name}='${value}'`);
  return [`    ${platform})`, ...lines, '      ;;'].join('\n');
}

const version = await readVersion();
if (!/^[\w.-]+$/.test(version)) throw new Error('版本号只能有字母、数字、点和横线');
const { tag } = values;
if (tag !== undefined && !/^v\w[\w.-]*$/.test(tag)) {
  throw new Error('标签要以 v 开头，后面只能有字母、数字、点和横线');
}
const platforms = chosenPlatforms();
const out = resolve(values.out);
await mkdir(out, { recursive: true });
if (!values.web) await show('npm', ['run', 'build'], ROOT);
const builtFor = new Map(
  await Promise.all(
    platforms.map(async (platform) => [platform, await build(platform, version, out)] as const),
  ),
);
const template = await readFile(join(import.meta.dirname, 'install.sh'), 'utf8');
const cases = [...builtFor].map(([platform, built]) => describe(platform, built)).join('\n');
const script = template
  .replace('@VERSION@', () => version)
  .replace('@NODE_VERSION@', () => tools.node.version)
  .replace('@POSTGRES_VERSION@', () => tools.postgres.version)
  .replace('@SPEECH_VERSION@', () => tools.speech.version)
  .replace('    @PLATFORMS@) ;;', () => cases);
if (/@[A-Z_]+@/.test(script)) throw new Error('install.sh 里还有没有换掉的内容');
await writeFile(join(out, 'install.sh'), script);
await chmod(join(out, 'install.sh'), 0o755);

if (tag) {
  const files = Object.fromEntries(
    [...builtFor].map(([platform, { file, sha256, bytes }]) => [
      platform,
      { url: assetUrl(tag, file), sha256, bytes },
    ]),
  );
  // gfs update 从这里得知有没有新的。
  const latest: Latest = { version, files };
  await writeFile(join(out, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`);
}

console.log(`\n打好了，版本 ${version}，放在 ${out}：`);
for (const { file, bytes, sha256 } of builtFor.values()) {
  console.log(`  ${file}  ${(bytes / 1024 ** 2).toFixed(0)} MB  ${sha256}`);
}
console.log(`\n把 install.sh 和压缩包放在同一个目录，执行：sh ${join(out, 'install.sh')}`);
