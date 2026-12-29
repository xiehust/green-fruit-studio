// 在 Mac 上检查 studio 能不能不用 Docker 运行，由 check.sh 调用。用完即弃。
// 每一步都自己接住错误，写明意味着什么，然后接着做后面能做的。
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { GFS_ROOT: root, GFS_ARCH: arch, GFS_SYSTEM: system, GFS_CHIP: chip } = process.env;
const at = (...parts) => join(root, ...parts);
/** 只在我们自己的 Linux 上试这个脚本时用。 */
const onLinux = process.env.GFS_CHECK_ON_LINUX === '1';
const resultFile = join(homedir(), 'gfs-mac-result.txt');
const VERSION = readFileSync(join(here, 'VERSION'), 'utf8').trim();

const MAVEN = 'https://repo1.maven.org/maven2/io/zonky/test/postgres';
const FFMPEG = 'https://ffmpeg.martin-riedl.de/download/macos';
const pg = (name, sha256) => ({ url: `${MAVEN}/embedded-postgres-binaries-${name}/18.7.0/embedded-postgres-binaries-${name}-18.7.0.jar`, sha256 });
const FILES = {
  arm64: {
    'pg.jar': pg('darwin-arm64v8', '42b3812af4fd991ba3b06378590069b082a5912c77ee35b54b25800fcfc52af1'),
    'ffmpeg.zip': { url: `${FFMPEG}/arm64/1795207104_9.1/ffmpeg.zip`, sha256: '1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1' },
    'ffprobe.zip': { url: `${FFMPEG}/arm64/1795207104_9.1/ffprobe.zip`, sha256: '6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd' },
  },
  x64: {
    'pg.jar': pg('darwin-amd64', 'b30057b89dcf6d9c45b22d1f9acddd1a0c8999193d00e7fad8058b6863c6620b'),
    'ffmpeg.zip': { url: `${FFMPEG}/amd64/1795212433_9.1/ffmpeg.zip`, sha256: '35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e' },
    'ffprobe.zip': { url: `${FFMPEG}/amd64/1795212433_9.1/ffprobe.zip`, sha256: '41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad' },
  },
}[arch];
if (onLinux) FILES['pg.jar'] = pg('linux-arm64v8', '762b7e43792918748e1e19c027f3ea2b294e8574c58a110faeef0e239affac0f');

// ---------- 记住做到哪里，再跑一次接着来 ----------
const stateFile = at('state.json');
let state = { version: VERSION, steps: {} };
try {
  const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
  if (saved.version === VERSION) state = saved;
  // 换了一个压缩包：源码要用新的，下载好的程序留着。
  else for (const old of ['src', 'passkey', 'agents']) rmSync(at(old), { recursive: true, force: true });
} catch {}
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 1));

// ---------- 子进程：每个单独成组，停下来时一起收拾 ----------
const live = new Set();
/** 不带现有的登录和设置：家目录换成临时的，只留下需要的几个变量。 */
function cleanEnv(extra = {}) {
  const kept = {};
  for (const name of ['LANG', 'TERM', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy']) if (process.env[name]) kept[name] = process.env[name];
  return { ...kept, HOME: at('home'), TMPDIR: at('tmp'), PATH: [at('tools/node/bin'), at('tools/ff'), process.env.PATH, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter), ...extra };
}
/** 执行一个程序，返回退出码和输出。到时间就结束整组。show 为真时直接显示在屏幕上。 */
function run(command, args, { cwd = root, env, timeout = 120_000, show = false } = {}) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env: cleanEnv(env), detached: true, stdio: ['ignore', show ? 'inherit' : 'pipe', show ? 'inherit' : 'pipe'] });
    live.add(child);
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk) => { out = (out + chunk).slice(-400_000); });
    let late = false;
    const timer = setTimeout(() => { late = true; killGroup(child, 'SIGKILL'); }, timeout);
    const finish = (code) => { clearTimeout(timer); live.delete(child); done({ code: late ? null : code, late, out }); };
    child.on('error', (error) => { out += error.message; finish(127); });
    child.on('exit', (code) => {
      // 放到后台的孙进程可能还拿着输出，不等它。
      setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); finish(code); }, 150);
    });
  });
}
function killGroup(child, signal) {
  try { process.kill(-child.pid, signal); } catch {}
}
/** 结束所有从我们目录里启动的程序。只认我们自己的路径，不认名字。 */
async function sweep() {
  const list = await new Promise((done) => execFile('ps', ['-axww', '-o', 'pid=,command='], { maxBuffer: 64e6 }, (_, out) => done(out ?? '')));
  for (const line of list.split('\n')) {
    const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
    if (!pid || Number(pid) === process.pid || Number(pid) === process.ppid) continue;
    if (command.startsWith(`${root}/`) || command.includes(`${root}/tmp/`)) try { process.kill(Number(pid), 'SIGKILL'); } catch {}
  }
}
let stopping = false;
let finished = false;
async function cleanUp() {
  for (const child of live) killGroup(child, 'SIGTERM');
  await sleep(400);
  for (const child of live) killGroup(child, 'SIGKILL');
  await sweep();
  rmSync(at('tmp'), { recursive: true, force: true, maxRetries: 3 });
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    if (!finished) writeResult('中途停下了');
    await cleanUp();
    console.log(`\n停下了，启动过的程序都已关掉。再执行一次 check.sh 会接着做。\n不想做了就删掉 ${tilde(root)}。`);
    process.exit(130);
  });
}

// ---------- 结果 ----------
/** 结果里不留家目录、用户名、电脑名，也不留长得像密钥的内容。 */
function scrub(text) {
  const { username } = userInfo();
  const plain = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(text)
    .replaceAll('\u001b', '')
    .replace(/\[[0-9;]{1,8}m/g, '')
    .replaceAll(root, '<检查目录>')
    .replaceAll(here, '<压缩包>')
    .replaceAll(homedir(), '~')
    .replace(new RegExp(`(?<![A-Za-z0-9])${plain(username)}(?![A-Za-z0-9])`, 'g'), '<用户>')
    .replace(/\b(sk-|ghp_|gho_|github_pat_|AKIA|ASIA|xox[a-z]-|eyJ)[A-Za-z0-9_.-]{8,}/g, '<去掉了>')
    .replace(/\b(authorization|token|password|secret|api[-_]?key)(["']?\s*[:=]\s*(?:(?:bearer|basic)\s+)?)\S{6,}/gi, '$1$2<去掉了>')
    .replace(/\b(bearer)\s+\S{8,}/gi, '$1 <去掉了>')
    .replace(/\/\/[^/\s@:]+:[^/\s@]+@/g, '//<去掉了>@')
    .replace(/\b[\w-]+\.local\b/g, '<电脑名>')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<邮箱>');
}
const tilde = (text) => String(text).replaceAll(homedir(), '~');
const tail = (text, length = 700) => scrub(text).trim().slice(-length);
const MARK = { ok: '✓ 符合', bad: '✗ 不符合', skip: '– 没有做' };
function writeResult(note = '') {
  const lines = [
    `漫剧 studio 的 Mac 检查，第 ${VERSION} 版`,
    `macOS ${system}，${chip}，${new Date().toISOString().slice(0, 16)} UTC${note ? `，${note}` : ''}`,
    '',
  ];
  for (const { title, status, text, meaning, details } of Object.values(state.steps)) {
    lines.push(`${MARK[status]}  ${title}`, `    ${text}`);
    if (meaning) lines.push(`    意味着：${meaning}`);
    for (const one of details ?? []) lines.push(...String(one).split('\n').map((line) => `    | ${line}`));
    lines.push('');
  }
  writeFileSync(resultFile, scrub(lines.join('\n')), { mode: 0o600 });
}
/**
 * 做一步。work 返回 { status, text, meaning?, details? }。上次已经符合的不再做。
 * needs 是前面必须做好的步骤，没做好就跳过，不算不符合。
 */
async function step(id, title, explain, needs, work) {
  console.log(`\n【${title}】${explain}`);
  const saved = state.steps[id];
  if (saved?.status === 'ok') {
    console.log(`  ${MARK.ok}：上次已经做过。${saved.text}`);
    return;
  }
  const missing = needs.filter((one) => state.steps[one]?.status !== 'ok');
  let result;
  if (missing.length > 0) result = { status: 'skip', text: `要先做好“${missing.map((one) => state.steps[one]?.title ?? one).join('”“')}”，这次跳过。` };
  else {
    try {
      result = await work();
    } catch (error) {
      result = { status: 'bad', text: `做到一半出错：${error.message}`, meaning: '说不准，要看下面的内容。', details: [tail(error.stack ?? error)] };
    }
  }
  if (stopping) return new Promise(() => {});
  state.steps[id] = { title, ...result };
  save();
  writeResult('还没有做完');
  console.log(`  ${MARK[result.status]}：${tilde(result.text)}`);
  if (result.meaning) console.log(`  意味着：${result.meaning}`);
}

// ---------- 下载 ----------
const sha256 = (path) => new Promise((done, failed) => { const hash = createHash('sha256'); createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('end', () => done(hash.digest('hex'))).on('error', failed); });
async function download(name) {
  const kept = at('downloads', name);
  if (existsSync(kept)) return { ok: true };
  const { url, sha256: wanted } = FILES[name];
  console.log(`  下载 ${name}`);
  const fetchPart = () => run('curl', ['-fL', '--retry', '3', '--connect-timeout', '20', '-C', '-', '--progress-bar', '-o', `${kept}.part`, url], { show: true, timeout: 40 * 60_000 });
  let got = await fetchPart();
  // 上次已经下完、只是没来得及核对，或者服务器不支持接着下载时，会报 22 或 33。
  if ((got.code === 22 || got.code === 33) && existsSync(`${kept}.part`) && (await sha256(`${kept}.part`)) !== wanted) {
    rmSync(`${kept}.part`);
    got = await fetchPart();
  }
  if (!existsSync(`${kept}.part`)) return { ok: false, why: `${name} 下载不了（curl ${got.code ?? '太久'}）` };
  if (got.code !== 0 && (await sha256(`${kept}.part`)) !== wanted) return { ok: false, why: `${name} 没有下载完（curl ${got.code ?? '太久'}）` };
  if ((await sha256(`${kept}.part`)) !== wanted) {
    rmSync(`${kept}.part`);
    return { ok: false, why: `${name} 的校验值不对，已经删掉，没有运行` };
  }
  renameSync(`${kept}.part`, kept);
  return { ok: true };
}
/** 解到新目录，成功了才换上，这样中途停下不会留下一半。 */
async function unpack(target, work) {
  if (existsSync(at(target))) return;
  const fresh = at(`${target}.new`);
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh, { recursive: true });
  await work(fresh);
  renameSync(fresh, at(target));
}
async function must(command, args, options) {
  const got = await run(command, args, options);
  if (got.code !== 0) throw new Error(`${command.split('/').at(-1)} ${got.late ? '太久没有做完' : `失败（${got.code}）`}：${tail(got.out)}`);
  return got.out;
}
const node = at('tools/node/bin/node');
/** npm 用自己的空设置和缓存，不读现有的登录和公司的镜像。包的校验值写在 package-lock.json 里，对不上它会拒绝。 */
async function npmCi(cwd, args = []) {
  if (existsSync(join(cwd, '.installed'))) return;
  // npm 不让两种设置用同一个文件。
  for (const kind of ['user', 'global']) writeFileSync(at(`empty-${kind}-npmrc`), '');
  const npm = at('tools/node/lib/node_modules/npm/bin/npm-cli.js');
  await must(node, [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--registry', 'https://registry.npmjs.org', '--cache', at('npm-cache'), '--userconfig', at('empty-user-npmrc'), '--globalconfig', at('empty-global-npmrc'), ...args], { cwd, timeout: 30 * 60_000 });
  writeFileSync(join(cwd, '.installed'), '');
}
function ask(question) {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  // readline 会自己接住 Ctrl+C，要转给上面统一处理。
  lines.on('SIGINT', () => process.kill(process.pid, 'SIGINT'));
  return new Promise((done) => {
    lines.question(question, (answer) => { done(answer.trim()); lines.close(); });
    lines.on('close', () => done(''));
  });
}

// ---------- 单独启动和停止，给最后可选的几行用 ----------
const src = at('src');
const launch = (action) => run(node, ['prototype/launch.mjs', action, at('studio'), at('tools/pg'), src], { cwd: src, timeout: 90_000 });
const alive = (name) => { try { process.kill(Number(readFileSync(at('studio/run', `${name}.pid`), 'utf8')), 0); return true; } catch { return false; } };
async function stopStudio() {
  if (existsSync(at('studio/run'))) await sweepStudio();
}
async function sweepStudio() {
  if (['postgres', 'api', 'worker'].every(alive)) await launch('stop');
  await sweep();
}
if (process.argv[2] === 'studio') {
  mkdirSync(at('tmp'), { recursive: true });
  if (process.argv[3] === 'start') {
    if (!existsSync(at('tools/pg')) || !existsSync(join(src, '.installed'))) { console.log('还没有准备好，请先执行一次 check.sh。'); process.exit(1); }
    await stopStudio();
    const got = await launch('start');
    const url = /http:\/\/127\.0\.0\.1:\d+/.exec(got.out)?.[0];
    console.log(url ? `启动好了，请打开 ${url}\n停止：sh ${tilde(join(here, 'check.sh'))} studio stop` : `没有启动成功：\n${tail(got.out)}`);
  } else { await stopStudio(); console.log('已经停止。'); }
  process.exit();
}

// ---------- 开始 ----------
for (const dir of ['home', 'tmp', 'tools', 'downloads']) mkdirSync(at(dir), { recursive: true, mode: 0o700 });
// 检查期间不让电脑睡着。
if (!onLinux) spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
if (Object.keys(state.steps).length > 0) console.log('\n接着上次的做，已经符合的不再重复。');

const BROWSERS = [['safari', 'Safari'], ['chrome', 'Google Chrome']];
async function passkey(name) {
  const cwd = at('passkey');
  if (!existsSync(cwd)) cpSync(join(here, 'src/prototype/passkey'), cwd, { recursive: true });
  await npmCi(cwd);
  const { startPasskeyTrial } = await import(pathToFileURL(join(cwd, 'server.mjs')).href);
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const trial = await startPasskeyTrial({ label: name, onDone: finish });
  const opened = onLinux ? await run(process.env.GFS_FAKE_OPEN, [name, trial.url], { timeout: 60_000, env: { FAKE_CHROME: process.env.FAKE_CHROME, FAKE_PASSKEY: process.env.FAKE_PASSKEY ?? '' } }) : await run('open', ['-a', name, trial.url], { timeout: 20_000 });
  if (opened.code !== 0) { trial.stop(); return { status: 'skip', text: `打不开 ${name}，可能没有安装。` }; }
  console.log(`  请到 ${name} 里照网页做，按两次按钮。做好会自动接着往下；做不了就在网页上点“跳过”。最多等 5 分钟。`);
  const timer = setTimeout(() => finish(null), 5 * 60_000);
  const got = await done;
  clearTimeout(timer);
  await sleep(300);
  trial.stop();
  if (!got) return { status: 'skip', text: '5 分钟里没有做完。', details: trial.log.map((one) => JSON.stringify(one)) };
  const agent = /Version\/([\d.]+).*Safari|Chrome\/([\d.]+)/.exec(got.browser);
  const details = [`浏览器版本 ${agent?.[1] ?? agent?.[2] ?? '不清楚'}`, ...got.notes];
  if (got.ok) return { status: 'ok', text: `登记和批准都成功，换了端口也行。`, details };
  if (got.notes.some((one) => one.startsWith('主人选了跳过'))) return { status: 'skip', text: '你选了跳过。', details };
  return { status: 'bad', text: '没有成功。', meaning: `在 ${name} 里要退回用密码登录和批准，别的功能不受影响。`, details };
}
for (const [id, name] of BROWSERS) await step(`passkey-${id}`, `按指纹：${name}`, `打开一个本机网页，登记一次、批准一次。假的，不花钱。`, [], () => passkey(name));
console.log('\n要你动手的都做完了，后面不用管，可以去做别的。');

await step('download', '下载程序', '数据库和 FFmpeg，约 130 MB，每个都核对校验值。', [], async () => {
  const failed = [];
  for (const name of Object.keys(FILES)) { const got = await download(name); if (!got.ok) failed.push(got.why); }
  if (failed.length > 0) return { status: 'bad', text: `${failed.join('；')}。再执行一次会接着下载。`, meaning: '多半是网络问题，不说明方案不行。' };
  await unpack('tools/pg', async (dir) => {
    await must('unzip', ['-q', '-o', at('downloads/pg.jar'), '-d', at('tmp/jar')]);
    const inner = (await must('ls', [at('tmp/jar')])).split('\n').find((one) => one.endsWith('.txz'));
    await must('tar', ['-xf', at('tmp/jar', inner), '-C', dir]);
    rmSync(at('tmp/jar'), { recursive: true });
  });
  await unpack('tools/ff', async (dir) => { for (const name of ['ffmpeg', 'ffprobe']) await must('unzip', ['-q', '-o', at('downloads', `${name}.zip`), '-d', dir]); });
  if (onLinux) for (const name of ['ffmpeg', 'ffprobe']) { rmSync(at('tools/ff', name)); cpSync(join(process.env.GFS_LINUX_FFMPEG, name), at('tools/ff', name)); }
  return { status: 'ok', text: '下载好了，校验值都一致。' };
});

await step('run', '系统让不让运行', '从网上下载的程序，Mac 可能会拦下来。', ['download'], async () => {
  const wanted = { 'Node': [node, ['--version'], /^v26\./], 'PostgreSQL': [at('tools/pg/bin/postgres'), ['--version'], /18\.7/], 'FFmpeg': [at('tools/ff/ffmpeg'), ['-version'], /ffmpeg version/], 'ffprobe': [at('tools/ff/ffprobe'), ['-version'], /ffprobe version/] };
  const details = []; const blocked = [];
  for (const [name, [path, args, right]] of Object.entries(wanted)) {
    const got = await run(path, args, { timeout: 60_000 });
    const first = got.out.trim().split('\n')[0]?.slice(0, 90);
    details.push(`${name}：${first || `没有输出，退出码 ${got.code}`}`);
    if (!right.test(got.out)) blocked.push(name);
  }
  if (blocked.length > 0) return { status: 'bad', text: `${blocked.join('、')} 运行不了。`, meaning: '朋友的 Mac 上也会这样，要换来源，或者自己签名。这是大问题。', details };
  return { status: 'ok', text: '四个程序都能运行，没有被拦。', details };
});

await step('source', '准备 studio', '下载它用到的 npm 包，约 110 MB，校验值写在清单里。', [], async () => {
  if (!existsSync(src)) await unpack('src', async (dir) => cpSync(join(here, 'src'), dir, { recursive: true }));
  await npmCi(src);
  await must(node, ['node_modules/vite/bin/vite.js', 'build', 'apps/web'], { cwd: src, timeout: 5 * 60_000 });
  return { status: 'ok', text: '装好了，网页也构建好了。' };
});

await step('database', '数据库', '不用 Docker，不开端口，再强行结束它，看会不会丢东西。', ['run', 'source'], async () => {
  rmSync(at('tmp/trial'), { recursive: true, force: true });
  const { code, out } = await run(node, ['prototype/pg-trial.mjs', at('tools/pg'), at('tmp/trial')], { cwd: src });
  const pick = (name) => new RegExp(`${name}：(\\d+) ms`).exec(out)?.[1] ?? '?';
  const details = [`第一次启动 ${pick('第一次启动到能连')} 毫秒，以后 ${pick('再次启动到能连')} 毫秒，强行结束后 ${pick('只杀主进程（kill -9）之后启动到能连')} 毫秒`, `socket 路径长 ${join(homedir(), '.green-fruit/run/.s.PGSQL.5432').length}，上限约 103`];
  if (code === 0 && /监听的 TCP： 没有/.test(out) && /没有丢/.test(out)) return { status: 'ok', text: '能跑，没有开端口，强行结束后自己恢复，没有丢数据。', details };
  return { status: 'bad', text: code === 0 ? '跑起来了，但有一项和预期不同。' : '没有跑起来。', meaning: '数据库这一块的方案要改，这是大问题。', details: [...details, tail(out)] };
});

await step('studio', '启动真的 studio', '接口、后台和数据库一起放到后台，看网页能不能打开。', ['database'], async () => {
  await stopStudio();
  const { out } = await launch('start');
  const port = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out)?.[1];
  const logs = () => ['api', 'worker', 'postgres'].map((name) => { try { return `${name}：${tail(readFileSync(at('studio/logs', `${name}.log`), 'utf8'), 300)}`; } catch { return `${name}：没有日志`; } });
  if (!port) { await sweep(); return { status: 'bad', text: '没有启动成功。', meaning: '要看日志才知道，可能是大问题。', details: [tail(out), ...logs()] }; }
  const page = await fetch(`http://127.0.0.1:${port}/`).then(async (answer) => answer.status === 200 && (await answer.text()).includes('<div id="root"'), () => false);
  const pid = readFileSync(at('studio/run/api.pid'), 'utf8');
  const listening = (await run('lsof', ['-nP', '-a', '-p', pid, '-iTCP', '-sTCP:LISTEN'])).out;
  const onlyLocal = listening.includes(`127.0.0.1:${port}`) && !/TCP \*:/.test(listening);
  const stopped = await launch('stop');
  await sweep();
  const details = out.trim().split('\n').map((line) => line.trim());
  if (page && onlyLocal && stopped.code === 0) return { status: 'ok', text: '网页能打开，只有这台电脑能连，也能正常停止。', details };
  return { status: 'bad', text: `网页${page ? '能' : '不能'}打开；${onlyLocal ? '只监听本机' : '监听的地址不对'}；停止${stopped.code === 0 ? '正常' : '不正常'}。`, meaning: '这一块要改，改完再试。', details: [...details, tail(listening, 300), ...logs()] };
});

await step('tests', 'studio 自己的测试', '五百多条，几分钟，这时电脑会比较忙。', ['database'], async () => {
  const report = at('tmp/tests.json');
  const from = Date.now();
  const ticker = setInterval(() => process.stdout.write(`\r  已经跑了 ${Math.round((Date.now() - from) / 1000)} 秒 `), 1000);
  const got = await run(node, ['node_modules/vitest/vitest.mjs', 'run', 'packages/db', 'packages/media', 'apps/api', 'packages/models/test/simulated-video.test.ts', '--exclude', '**/leftovers.test.ts', '--reporter=json', `--outputFile=${report}`], { cwd: src, env: { EMBEDDED_PG: at('tools/pg'), EMBEDDED_TCP: '1' }, timeout: 30 * 60_000 });
  clearInterval(ticker);
  process.stdout.write('\r');
  if (!existsSync(report)) return { status: 'bad', text: got.late ? '半小时没有跑完。' : '测试没有跑起来。', meaning: '说不准，要看下面的内容。', details: [tail(got.out)] };
  const { numTotalTests: total, numPassedTests: passed, testResults } = JSON.parse(readFileSync(report, 'utf8'));
  const wrong = testResults.flatMap((file) => file.status !== 'passed' && file.assertionResults.length === 0 ? [`${file.name}：${file.message}`] : file.assertionResults.filter((one) => one.status === 'failed').map((one) => `${one.fullName}：${one.failureMessages[0]?.split('\n')[0]}`));
  const text = `${total} 条过了 ${passed} 条，用了 ${Math.round((Date.now() - from) / 1000)} 秒。`;
  if (wrong.length === 0 && total > 0) return { status: 'ok', text };
  return { status: 'bad', text, meaning: wrong.length > 20 ? '失败的太多，这一块要重新看。' : '多半是个别地方要照顾 Mac，不影响整个方案，要一条条看。', details: wrong.slice(0, 40).map((one) => tail(one, 260)) };
});

const PUBLIC = { codex: /^codex-cli \d+\.\d+/m, claude: /^\d+\.\d+\.\d+ \(Claude Code\)\s*$/m };
/** 找一个能用的：先用已经装好的，在临时的家目录里跑；公司内部的、太旧的都不用。 */
async function findAgent(name) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const path = join(dir, name);
    if (!dir || !existsSync(path)) continue;
    const got = await run(path, ['--version'], { env: { CODEX_HOME: at('home/codex'), CLAUDE_CONFIG_DIR: at('home/claude') }, timeout: 30_000 });
    if (got.code !== 0 || !PUBLIC[name].test(got.out)) return null;
    if (name === 'codex' && !(await run(path, ['sandbox', '--help'], { env: { CODEX_HOME: at('home/codex') }, timeout: 30_000 })).out.includes('--permission-profile')) return null;
    return dir;
  }
  return null;
}
async function installAgent(name) {
  console.log('  这台机器上没有合适的，下载公开版到临时目录，约 150 MB。');
  const cwd = at('agents', name);
  if (!existsSync(cwd)) cpSync(join(here, 'src/prototype/mac-check', name), cwd, { recursive: true });
  await npmCi(cwd);
  // npm 不执行安装脚本，Claude Code 的程序要由它自己的这一个放好。
  if (name === 'claude') await must(node, ['node_modules/@anthropic-ai/claude-code/install.cjs'], { cwd });
  return join(cwd, 'node_modules/.bin');
}
async function tryAgent(name, dir) {
  const out = at('tmp', `${name}.json`);
  rmSync(out, { force: true });
  mkdirSync(at('home/codex'), { recursive: true });
  const got = await run(node, ['prototype/try-agents.mjs', name], { cwd: src, env: { PATH: [dir, at('tools/node/bin'), process.env.PATH].join(delimiter), GFS_TRY_DIR: at('tmp'), GFS_TRY_OUT: out }, timeout: 4 * 60_000 });
  return { shown: got.out, facts: existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {} };
}
for (const [name, label] of [['codex', 'Codex'], ['claude', 'Claude Code']]) {
  await step(name, label, '用假的模型服务试：能不能连上 studio，能不能把它启动起来。不用你的登录。', ['source'], async () => {
    let dir = await findAgent(name);
    let which = '用的是这台机器上装好的';
    if (!dir) { dir = await installAgent(name); which = '用的是临时下载的公开版'; }
    let { shown, facts } = await tryAgent(name, dir);
    if (!facts[`${name}Mcp`] && which.includes('装好的')) {
      which = '装好的没有成功，换成了临时下载的公开版';
      ({ shown, facts } = await tryAgent(name, await installAgent(name)));
    }
    const mcp = facts[`${name}Mcp`]; const picture = facts[`${name}Picture`]; const kept = facts[`${name}Alive`] && facts[`${name}Net`] === '能联网';
    const details = [which, ...shown.split('\n').map((line) => line.trim()).filter((line) => line && !/^WARNING: proceeding|^没有 (codex|claude)，跳过/.test(line)).slice(0, 24).map((line) => line.slice(0, 220)), ...(facts[`${name}Error`] ? [tail(facts[`${name}Error`])] : [])];
    if (mcp && picture && kept) return { status: 'ok', text: '能连上 studio，能看到图片，启动之后会一直在，也有网络。', details };
    if (mcp === undefined) return { status: 'bad', text: `${label} 自己没有跑起来。`, meaning: '还没有试到要试的东西，说明不了方案行不行。', details };
    const meaning = !mcp ? '最关键的一步没有成功，agent 和 studio 的连接方式要重新想。' : !kept ? 'studio 要改成在终端里启动，不能由 agent 启动。' : '图片要换一种给法，不影响别的。';
    return { status: 'bad', text: `连上 studio：${mcp ? '能' : '不能'}；看到图片：${picture ? '能' : '不能'}；启动后一直在、有网络：${kept ? '是' : '不是'}。`, meaning, details };
  });
}

// ---------- 收尾 ----------
await cleanUp();
writeResult();
finished = true;
const all = Object.values(state.steps);
const count = (status) => all.filter((one) => one.status === status).length;
const command = `sh ${tilde(join(here, 'check.sh'))}`;
console.log(`\n\u0007做完了：${count('ok')} 项符合，${count('bad')} 项不符合，${count('skip')} 项没有做。

请把这一个文件发回来：${tilde(resultFile)}
里面写了：系统版本和芯片、上面每一步的结果、用到的程序和浏览器版本、用了多久，没成功的还有一小段报错。
没有写：你的名字、电脑名、密钥、登录信息，也没有任何你的文件内容。可以先打开看看。
${count('bad') + count('skip') > 0 ? `\n想把没做成的再试一次：${command}\n` : ''}
刚才登记指纹时，“密码”里可能留下了名字带“漫剧 studio 检查（可以删）”的记录，网站是 localhost。
打开“密码”搜索 localhost 就能删；Chrome 里的在 chrome://password-manager/passwords。

想多试一点的话（可选，不做也行。先不要删目录，看到什么随便说一句就行）：
  1. ${command} studio start，打开它写的网址，再关掉终端、刷新网页，应该还在。
  2. 合上盖子几分钟再打开，刷新网页，应该还在。
  3. 重启电脑，再执行第 1 行，应该照样能打开。
`);
const answer = await ask(`现在删掉 ${tilde(root)} 吗？结果文件会留着。[y/N] `);
if (/^y/i.test(answer)) {
  if (existsSync(at('.made-by-gfs-check'))) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  console.log('删掉了。解开的压缩包可以自己删。');
} else console.log(`留着。以后想删：rm -rf ${tilde(root)}`);
process.exit();
