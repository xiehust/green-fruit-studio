// 用完即弃。不用 Docker、只开 Unix socket 的 PostgreSQL：量启动时间、占用、强行结束后能不能恢复。
// 用法：node pg-trial.mjs <解开的 native 目录> <新的家目录>
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

const [native, home] = process.argv.slice(2).map((one) => resolve(one));
if (existsSync(home)) throw new Error('家目录要是新的');
mkdirSync(home, { mode: 0o700 });
const data = join(home, 'db');
const run = join(home, 'run');
mkdirSync(run, { mode: 0o700 });
const bin = (name) => join(native, 'bin', name);
const env = { PATH: process.env.PATH, LC_ALL: 'C' };
const du = (path) => execFileSync('du', ['-sm', path], { encoding: 'utf8' }).split('\t')[0];
const timed = async (name, work) => {
  const from = performance.now();
  const result = await work();
  console.log(`${name}：${Math.round(performance.now() - from)} ms`);
  return result;
};

await timed('initdb', () =>
  execFileSync(bin('initdb'), [
    ...['-D', data, '-U', 'green_fruit', '--encoding=UTF8'],
    ...['--locale-provider=builtin', '--locale=C.UTF-8', '--auth-local=peer', '--auth-host=reject'],
  ], { env, stdio: 'pipe' }),
);
// 系统用户名和数据库用户名不同，peer 要一条对应关系。
const me = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
writeFileSync(join(data, 'pg_hba.conf'), 'local all all peer map=owner\n');
writeFileSync(join(data, 'pg_ident.conf'), `owner "${me}" green_fruit\n`);
console.log(`initdb 之后占 ${du(data)} MB`);

let server;
async function start() {
  server = spawn(bin('postgres'), [
    ...['-D', data, '-k', run, '-c', 'listen_addresses=', '-c', 'unix_socket_permissions=0700'],
  ], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  server.stderr.on('data', (chunk) => (log += chunk));
  for (;;) {
    const client = new pg.Client({ host: run, user: 'green_fruit', database: 'postgres' });
    client.on('error', () => {});
    try {
      await client.connect();
      return { client, log: () => log };
    } catch (error) {
      if (server.exitCode !== null) throw new Error(log);
      await sleep(10);
    } finally {
      // 下面自己关。
    }
  }
}
const stopped = () => new Promise((done) => server.once('exit', done));

let { client } = await timed('第一次启动到能连', start);
await client.query('create database green_fruit');
const show = async (sql) => console.log(sql, JSON.stringify((await client.query(sql)).rows[0]));
await show('select version()');
await show("select datcollate, datctype, datlocprovider, datlocale from pg_database where datname='green_fruit'");
await show("select current_setting('TimeZone') tz, current_setting('listen_addresses') listen, current_setting('data_checksums') checksums, current_setting('fsync') fsync");
console.log('socket', execFileSync('ls', ['-la', run], { encoding: 'utf8' }));
console.log('监听的 TCP：', execFileSync('sh', ['-c', `lsof -nP -a -p ${server.pid} -iTCP -sTCP:LISTEN 2>/dev/null || echo 没有`], { encoding: 'utf8' }).trim());
await client.query('create table t(id int primary key, x text)');
await client.end();

let done = stopped();
await timed('正常停止', async () => { server.kill('SIGINT'); await done; });
({ client } = await timed('再次启动到能连', start));

// 一边写一边强行结束主进程，看写成功的还在不在。
let written = 0;
const writing = (async () => {
  try {
    for (;;) {
      await client.query('insert into t values ($1, repeat($2, 1000))', [written + 1, 'x']);
      written += 1;
    }
  } catch {}
})();
await sleep(1500);
done = stopped();
server.kill('SIGKILL');
await Promise.all([done, writing]);
console.log('postmaster.pid 还在：', existsSync(join(data, 'postmaster.pid')));
const again = await timed('只杀主进程（kill -9）之后启动到能连', start);
const count = (await again.client.query('select count(*)::int n, max(id) m from t')).rows[0];
console.log(`写成功 ${written} 条，恢复后 ${count.n} 条`, count.n >= written ? '没有丢' : '丢了');
console.log(again.log().split('\n').filter((one) => /recover|redo|interrupted|FATAL|lock file/.test(one)).join('\n'));
await again.client.end();
console.log(`现在占 ${du(data)} MB`);
done = stopped();
server.kill('SIGINT');
await done;
