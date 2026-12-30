import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { build } from 'vite';
import { PLATFORMS } from '../../apps/cli/src/tools.ts';

/**
 * 打出检查用的压缩包：npm run package:check。里面有同一份程序的旧、新两个版本号，用来检查更新；插件；在这台机器上
 * 做的一份“搬走”的，用来检查换电脑；还有检查的步骤。平常打两种 Mac 的，后面可以写别的系统。
 */
const ROOT = resolve(import.meta.dirname, '../..');
const run = promisify(execFile);
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string', default: join(ROOT, 'release') } },
});
const platforms =
  positionals.length > 0 ? positionals : PLATFORMS.filter((one) => one.startsWith('darwin'));

const work = await mkdtemp(join(tmpdir(), 'gf-check-'));
try {
  const top = join(work, 'gfs-check');
  const web = join(work, 'web');
  await mkdir(join(top, 'moved'), { recursive: true });
  await run('npx', ['vite', 'build', 'apps/web', '--outDir', web], { cwd: ROOT });
  const commit = (await run('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT })).stdout.trim();
  const pack = (name: string, version: string) =>
    run(
      process.execPath,
      [
        ...['packaging/package.ts', ...platforms],
        ...['--web', web, '--out', join(top, name), '--version', version],
      ],
      { cwd: ROOT, maxBuffer: 2 ** 26 },
    );
  await Promise.all([
    pack('old', `2000.01.01-0000-${commit}`),
    pack('new', `2000.01.02-0000-${commit}`),
    // 数据库也用 studio 自带的，这台机器上不用有 Docker。
    run('npx', ['vitest', 'run', '--config', 'packaging/check/vitest.config.ts'], {
      cwd: ROOT,
      env: { ...process.env, TEST_POSTGRES: 'bundled', MOVED_TO: join(top, 'moved') },
    }),
  ]);
  // 依赖都打进同一个文件，那台电脑上只有装好的 Node。
  await build({
    root: ROOT,
    logLevel: 'warn',
    configFile: false,
    ssr: { noExternal: true },
    build: {
      ssr: 'packaging/check/check.ts',
      outDir: top,
      emptyOutDir: false,
      target: 'node26',
      rolldownOptions: { output: { entryFileNames: 'check.mjs', codeSplitting: false } },
    },
  });
  for (const path of ['.claude-plugin', 'plugins']) {
    await cp(join(ROOT, path), join(top, path), { recursive: true });
  }
  await cp(join(import.meta.dirname, 'check.sh'), join(top, 'check.sh'));
  const out = resolve(values.out);
  await mkdir(out, { recursive: true });
  const target = join(out, 'gfs-check.tar.gz');
  await run('tar', [
    ...['-czf', target, '--owner=0', '--group=0', '--numeric-owner', '--sort=name'],
    ...['-C', work, 'gfs-check'],
  ]);
  console.log(
    `打好了：${target}\n在要检查的电脑上：tar xf gfs-check.tar.gz && sh gfs-check/check.sh`,
  );
} finally {
  await rm(work, { recursive: true, force: true });
}
