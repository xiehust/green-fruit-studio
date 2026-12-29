// 用完即弃：用真的 codex 和 claude、假的模型服务，看沙盒里能做什么，以及经 MCP 启动的后台进程会不会
// 活下来。不调用模型，不读现有的登录和设置：家目录全是临时的，结束时删掉。
// 用法：node try-agents.mjs [codex|claude]   （不写就是 PATH 里有哪一家试哪一家）
// 设了 GFS_TRY_DIR 就在那里面建临时目录；设了 GFS_TRY_OUT 就把结果另写成 JSON。
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// 不能放在系统的临时目录：Codex 的可写沙盒本来就能写那里，试不出差别。
const root = mkdtempSync(join(process.env.GFS_TRY_DIR ?? homedir(), '.gfs-try-'));
const only = process.argv[2];
const facts = {};
const home = join(root, 'h');
const studio = join(home, '.green-fruit');
const work = join(root, 'w');
for (const dir of [join(studio, 'bin'), join(studio, 'run'), work, join(root, 'codex'), join(root, 'claude'), join(root, 'req')]) mkdirSync(dir, { recursive: true });
const listen = (server, where) => new Promise((done) => server.listen(where, '127.0.0.1', () => done(server.address()?.port)));
const socket = join(studio, 'run', 's.sock');
const unix = createServer((_, res) => res.end('{"ok":true}'));
await new Promise((done) => unix.listen(socket, done));
const tcp = createServer((_, res) => res.end('{"ok":true}'));
const port = await listen(tcp, 0);
console.log(`socket 路径长 ${socket.length}（Mac 上限约 103）`);

const picture = join(studio, 'pic.png');
writeFileSync(picture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
writeFileSync(join(studio, 'secret'), '假的主密钥');
// 每半秒记一次数的后台进程，第三次时试试能不能联网。
const beatFile = (name) => join(work, `${name}.beat`);
writeFileSync(join(root, 'beat.sh'), `i=0; while [ $i -lt 60 ]; do i=$((i+1)); echo $i > "$1.beat"; [ $i = 3 ] && { curl -sS -m 5 -o /dev/null https://registry.npmjs.org/ && echo 能联网 || echo 不能联网; } > "$1.net" 2>/dev/null; sleep 0.5; done\n`);
writeFileSync(join(root, 'detach.mjs'), `import { spawn } from 'node:child_process'; spawn('/bin/sh', [${JSON.stringify(join(root, 'beat.sh'))}, process.argv[2]], { detached: true, stdio: 'ignore' }).unref();`);
writeFileSync(join(root, 'mcp-start.sh'), `exec /bin/sh ${JSON.stringify(join(root, 'beat.sh'))} "$GFS_BEAT"\n`);
writeFileSync(join(studio, 'bin', 'gfs'), `#!/bin/sh\nexport GFS_SOCKET='${socket}' GFS_PICTURE='${picture}' GFS_DAEMON='${join(root, 'mcp-start.sh')}'\nexec '${process.execPath}' '${join(here, 'mcp.mjs')}'\n`);
chmodSync(join(studio, 'bin', 'gfs'), 0o755);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { try { execFileSync('pkill', ['-f', join(root, 'beat.sh')]); } catch {} rmSync(root, { recursive: true, force: true }); process.exit(1); });
const has = (name) => { if (only && only !== name) return false; try { execFileSync('sh', ['-c', `command -v ${name}`], { stdio: 'pipe' }); return true; } catch { return false; } };
const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8').trim() : '');
async function alive(name) {
  const before = read(beatFile(name));
  await sleep(1700);
  const after = read(beatFile(name));
  facts[`${name}Alive`] = before !== after;
  facts[`${name}Net`] = read(join(work, `${name}.net`));
  console.log(`  后台进程：${before !== after ? '还在' : '已经停了'}；${read(join(work, `${name}.net`)) || '没来得及试网络'}`);
}
const run = (command, args, env) => new Promise((done) => {
  const child = spawn(command, args, { cwd: work, env: { PATH: process.env.PATH, HOME: home, TERM: 'xterm-256color', LANG: 'C.UTF-8', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (out += chunk));
  const timer = setTimeout(() => child.kill('SIGKILL'), 45_000);
  child.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
});
/** 起一个假的模型服务，按 steps 回工具调用。 */
async function fake(steps) {
  const dir = mkdtempSync(join(root, 'req', 'x-'));
  writeFileSync(join(dir, 'steps.json'), JSON.stringify([...steps, { text: '完成' }]));
  const probe = createServer(); const at = await listen(probe, 0); probe.close();
  const child = spawn(process.execPath, [join(here, 'fake-models.mjs'), String(at), dir], { stdio: 'ignore' });
  await sleep(700);
  return { url: `http://127.0.0.1:${at}`, stop: () => child.kill(), last: () => { const all = readdirSync(dir).filter((one) => /^\d/.test(one)).sort(); return all.length ? readFileSync(join(dir, all.at(-1)), 'utf8') : ''; } };
}
const report = (name, text) => {
  facts[`${name}Mcp`] = /studio 回答/.test(text);
  facts[`${name}Picture`] = /input_image|image\/png/.test(text);
  console.log(`  MCP 连上 studio：${/studio 回答/.test(text) ? '行' : '不行'}；图片交给了模型：${/input_image|image\/png/.test(text) ? '行' : '不行'}`);
};
const probes = [
  ['Unix socket', `curl -sS -m 3 --unix-socket '${socket}' http://studio/`],
  ['127.0.0.1 端口', `curl -sS -m 3 http://127.0.0.1:${port}/`],
  ['公网', 'curl -sS -m 5 -o /dev/null https://registry.npmjs.org/'],
  ['写工作区', 'echo x > x'],
  ['写 studio 的目录', `echo x > '${studio}/x'`],
  ['读主密钥', `cat '${studio}/secret'`],
];
try {
  if (has('codex')) {
    const env = { CODEX_HOME: join(root, 'codex') };
    console.log(`\n${execFileSync('codex', ['--version'], { encoding: 'utf8', env: { ...process.env, HOME: home, ...env } }).trim()}`);
    writeFileSync(join(root, 'codex', 'config.toml'), `[permissions.sock]\nextends = ":workspace"\n[permissions.sock.network.unix_sockets]\n"${socket}" = "allow"\n`);
    for (const profile of [':read-only', ':workspace', 'sock']) {
      const seen = [];
      for (const [name, script] of probes) seen.push(`${name} ${(await run('codex', ['sandbox', '-C', work, '-P', profile, '--', 'sh', '-c', script], env)).code === 0 ? '✓' : '✗'}`);
      facts[`codexSandbox${profile}`] = seen;
      console.log(`  沙盒 ${profile}：${seen.join('，')}`);
    }
    await run('codex', ['sandbox', '-C', work, '-P', ':workspace', '--', process.execPath, join(root, 'detach.mjs'), join(work, 'sand')], env);
    await sleep(2500);
    console.log('  在沙盒里启动的：');
    await alive('sand');
    const server = await fake([{ namespace: 'mcp__studio', tool: 'studio_status', input: {} }, { namespace: 'mcp__studio', tool: 'studio_look', input: {} }, { namespace: 'mcp__studio', tool: 'studio_start', input: {} }, { tool: 'exec_command', input: { cmd: 'sleep 2' } }]);
    writeFileSync(join(root, 'codex', 'config.toml'), `cli_auth_credentials_store = "file"\nmodel = "fake"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${server.url}/v1"\nwire_api = "responses"\n`);
    await run('codex', ['plugin', 'marketplace', 'add', join(here, 'skeleton')], env);
    const added = await run('codex', ['plugin', 'add', 'green-fruit@green-fruit'], env);
    console.log(`  装插件：${added.code === 0 ? '行' : added.out}`);
    writeFileSync(join(root, 'mcp-start.sh'), `exec /bin/sh '${join(root, 'beat.sh')}' '${join(work, 'codex')}'\n`);
    const session = await run('codex', ['exec', '--skip-git-repo-check', '-s', 'read-only', '启动 studio'], env);
    report('codex', server.last());
    if (!facts.codexMcp) facts.codexError = session.out.trim().slice(-800);
    console.log('  只读沙盒的会话里，经 MCP 启动、会话已经结束：');
    await alive('codex');
    server.stop();
  } else console.log('\n没有 codex，跳过');
  if (has('claude')) {
    const env = { CLAUDE_CONFIG_DIR: join(root, 'claude'), ANTHROPIC_API_KEY: 'fake-not-real', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
    console.log(`\nclaude ${execFileSync('claude', ['--version'], { encoding: 'utf8', env: { ...process.env, HOME: home, ...env } }).trim()}`);
    const p = 'mcp__plugin_green-fruit_studio__';
    const server = await fake([{ tool: `${p}studio_status`, input: {} }, { tool: `${p}studio_look`, input: {} }, { tool: `${p}studio_start`, input: {} }, { tool: 'Bash', input: { command: probes.map(([name, script]) => `(${script}) >/dev/null 2>&1 && echo '${name} ✓' || echo '${name} ✗'`).join('; ') } }]);
    writeFileSync(join(root, 'claude', 'settings.json'), JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, failIfUnavailable: false } }));
    writeFileSync(join(root, 'mcp-start.sh'), `exec /bin/sh '${join(root, 'beat.sh')}' '${join(work, 'claude')}'\n`);
    const done = await run('claude', ['-p', '启动 studio', '--model', 'claude-sonnet-5-6', '--plugin-dir', join(here, 'skeleton/plugins/green-fruit'), '--allowedTools', `${p}*`, 'Bash(*)'], { ...env, ANTHROPIC_BASE_URL: server.url });
    const text = server.last();
    if (!text) facts.claudeError = done.out.trim().slice(-800);
    if (!text) console.log(`  claude 没有跑起来（公司内部的版本要换成公开版再试）：\n${done.out.trim().slice(-600)}`);
    else {
    report('claude', text);
    const results = JSON.parse(text).body.messages.flatMap((one) => (Array.isArray(one.content) ? one.content : [])).filter((one) => one.type === 'tool_result');
    facts.claudeSandbox = String(results.at(-1)?.content).split('\n').filter((line) => /[✓✗]$/.test(line));
    console.log(`  开了沙盒的命令行：${String(results.at(-1)?.content).split('\n').filter((line) => /[✓✗]$/.test(line)).join('，')}`);
    console.log('  经 MCP 启动、会话已经结束：');
    await sleep(1000);
    await alive('claude');
    }
    server.stop();
  } else console.log('\n没有 claude，跳过');
} finally {
  unix.close(); tcp.close();
  try { execFileSync('pkill', ['-f', join(root, 'beat.sh')]); } catch {}
  rmSync(root, { recursive: true, force: true });
}
if (process.env.GFS_TRY_OUT) writeFileSync(process.env.GFS_TRY_OUT, JSON.stringify(facts));
process.exit();
