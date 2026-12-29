// 用完即弃：不用 Docker、不占数据库端口，把真的 studio 放到后台。
// 用法：node launch.mjs start|stop <家目录> <PostgreSQL 目录> <程序目录>
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [action, home, pg, app] = [process.argv[2], ...process.argv.slice(3).map((one) => resolve(one))];
const at = (...parts) => join(home, ...parts);
const T0 = performance.now();
const say = (text) => console.log(`${String(Math.round(performance.now() - T0)).padStart(5)} ms  ${text}`);
if (action === 'stop') {
  for (const name of ['worker', 'api', 'postgres']) {
    const pid = Number(readFileSync(at('run', `${name}.pid`), 'utf8'));
    process.kill(pid, name === 'postgres' ? 'SIGINT' : 'SIGTERM');
    for (;;) { try { process.kill(pid, 0); await sleep(30); } catch { break; } }
    say(`已停止 ${name}`);
  }
  process.exit();
}
for (const dir of ['.', 'run', 'logs', 'media']) mkdirSync(at(dir), { recursive: true, mode: 0o700 });
// detached 就是 setsid，Mac 没有 setsid 命令，所以由 Node 来做。
function background(name, command, args, env, cwd) {
  const log = openSync(at('logs', `${name}.log`), 'a', 0o600);
  const child = spawn(command, args, { detached: true, stdio: ['ignore', log, log], env, cwd });
  child.unref();
  writeFileSync(at('run', `${name}.pid`), String(child.pid), { mode: 0o600 });
}
const base = { PATH: process.env.PATH, HOME: home, LC_ALL: 'C' };
if (!existsSync(at('db', 'PG_VERSION'))) {
  execFileSync(join(pg, 'bin/initdb'), ['-D', at('db'), '-U', 'green_fruit', '--encoding=UTF8', '--locale-provider=builtin', '--locale=C.UTF-8', '--auth-local=peer', '--auth-host=reject'], { env: base, stdio: 'pipe' });
  const me = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
  writeFileSync(at('db', 'pg_hba.conf'), 'local all all peer map=owner\n');
  writeFileSync(at('db', 'pg_ident.conf'), `owner "${me}" green_fruit\n`);
  const secret = () => randomBytes(32).toString('hex');
  writeFileSync(at('secrets.json'), JSON.stringify({ SESSION_SECRET: secret(), SECRETS_KEY: secret() }), { mode: 0o600 });
  say('第一次：建好数据库和密钥');
}
background('postgres', join(pg, 'bin/postgres'), ['-D', at('db'), '-k', at('run'), '-c', 'listen_addresses=', '-c', 'unix_socket_permissions=0700', '-c', 'timezone=UTC', '-c', 'log_timezone=UTC'], base);
const port = await new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
// 数据库用 peer 认人，不看密码；代码现在要求这一项不为空，填一个说明。
const env = { ...base, ...JSON.parse(readFileSync(at('secrets.json'), 'utf8')), PGHOST: at('run'), PGUSER: 'green_fruit', PGDATABASE: 'postgres', PGPASSWORD: 'peer-not-used', MEDIA_DIR: at('media'), HOST: '127.0.0.1', PORT: String(port), SIMULATED_STEP_MS: '200' };
say(execFileSync(process.execPath, ['packages/db/src/migrate-cli.ts'], { cwd: app, env, encoding: 'utf8' }).trim().slice(0, 60));
background('api', process.execPath, ['apps/api/src/main.ts'], env, app);
background('worker', process.execPath, ['apps/worker/src/main.ts'], env, app);
for (;;) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch {} await sleep(30); }
say(`网页能打开了：http://127.0.0.1:${port}`);
while (!readFileSync(at('logs', 'worker.log'), 'utf8').includes('后台任务进程已启动')) await sleep(30);
say('后台任务进程也好了');
