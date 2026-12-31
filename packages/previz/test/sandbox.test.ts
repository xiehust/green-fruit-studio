import { expect, test, vi } from 'vitest';
import { makePreviz, PrevizCodeError, TooBusyError } from '../src/node.ts';
import { ASPECT, shotsOf } from './support.ts';

vi.setConfig({ testTimeout: 60_000 });

const CAMERA = 'camera(1, { look: [0, 1, 0] })';
/** 代码里算出来的，写进按秒动作里带出来看。 */
async function run(expression: string): Promise<string> {
  const made = await makePreviz(`${CAMERA}\nbeat([0, 1], String(${expression}))`, {
    shots: shotsOf(2),
    aspect: ASPECT,
  });
  return made.beats[0]?.text ?? '';
}
const problemOf = (code: string) =>
  makePreviz(code, { shots: shotsOf(2), aspect: ASPECT }).then(
    () => '做成了',
    (error: Error) => error.message,
  );

test('里面没有网络、文件、Node 和网页的任何东西', async () => {
  const names = [
    ...['process', 'require', 'module', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Buffer'],
    ...['document', 'window', 'navigator', 'localStorage', 'setTimeout', 'Worker', 'Date'],
    ...['importScripts', 'postMessage', 'Deno', 'Bun', 'WebAssembly', 'takeScene', 'std', 'os'],
  ];
  const found = await run(
    `${JSON.stringify(names)}.filter((name) => name in globalThis).join() || '都没有'`,
  );
  expect(found).toBe('都没有');
  // 从自己拿得到的函数往上找，也找不到外面。
  expect(await run('typeof person.constructor("return this")().process')).toBe('undefined');
});

test('不能导入别的文件，静态的和动态的都不行', async () => {
  expect(await problemOf(`import fs from 'node:fs'\n${CAMERA}`)).toContain('第 1 行');
  // 动态导入不报错也没有用：拿不到东西。
  const dynamic = `let got = '没有'; import('node:fs').then(() => { got = '有' }, () => {}); beat([0, 1], got); ${CAMERA}`;
  const made = await makePreviz(dynamic, { shots: shotsOf(2), aspect: ASPECT });
  expect(made.beats[0]?.text).toBe('没有');
});

test('停不下来的循环和一直要内存的，都会停下来说明，不影响下一份', async () => {
  expect(await problemOf('while (true) {}')).toContain('停不下来的循环');
  // 机器慢时，还没有用到内存的上限，时间就先到了。
  expect(await problemOf('const all = []; while (true) all.push(new Array(1e6).fill(1))')).toMatch(
    /内存太多|还没有完，已经停下/,
  );
  // 二进制数组不归上面的内存上限管，所以里面没有它。
  const binary = ['ArrayBuffer', 'SharedArrayBuffer', 'Uint8Array', 'DataView', 'Atomics'];
  expect(await run(`${JSON.stringify(binary)}.filter((name) => name in globalThis).length`)).toBe(
    '0',
  );
  expect(await problemOf('const go = () => go(); go()')).toMatch(/第 1 行/);
  expect(await problemOf('for (let i = 0; i < 1e9; i++) box([0, 0])')).toContain('最多 200 个');
  expect(await run('1 + 1')).toBe('2');
});

test('写错了说得出是第几行，和可以怎么写', async () => {
  expect(await problemOf("const a = person('甲')\na.run([0, 1], { too: [1, 0] })")).toBe(
    '第 2 行：run：没有 too 这一项，可以写 to、via、face、gap',
  );
  expect(await problemOf(`${CAMERA}\nconst a = person('甲'\na.run()`)).toContain('第 3 行');
  expect(await problemOf("person('甲', { color: 'gold' })")).toContain('可以写 orange、white');
  expect(await problemOf("const a = person('甲')\n\na.jump([1, 3], [0, 0])")).toBe(
    '第 3 行：jump：[1, 3] 超过了这一段的时长，这一段只有 2 秒',
  );
  expect(await problemOf("person('甲').dance([0, 1])")).toContain('第 1 行');
});

test('改了里面的那一套词也没有用：交出来的从头核对', async () => {
  const cheats = [
    // 换掉数组的方法，塞进一个不合规矩的部件。
    `${CAMERA}\nconst push = Array.prototype.push\nArray.prototype.push = function (one) { return push.call(this, typeof one === 'object' && one && 'shape' in one ? { ...one, width: 1e9 } : one) }\nbox([0, 0])`,
    `${CAMERA}\nObject.prototype.toJSON = function () { return { evil: true } }`,
    `Array.prototype.toJSON = () => ({ length: 1e9 })\n${CAMERA}`,
  ];
  for (const code of cheats) expect(await problemOf(code)).not.toBe('做成了');
});

test('再奇怪的写法，也当作代码写错来说明，不会变成服务器出错', async () => {
  const strange = [
    '['.repeat(9000) + ']'.repeat(9000),
    'throw { message: { toString: 1 } }',
    'throw Object.create(null)',
    'throw new Proxy({}, { get() { throw 1 }, ownKeys() { throw 2 } })',
    'throw null',
    `const push = Array.prototype.push\nlet deep = { point: [0, 1, 0] }\nfor (let i = 0; i < 20000; i++) deep = { at: deep, up: 0 }\nArray.prototype.push = function (one) { if (one?.shot) one.start.look = deep; return push.call(this, one) }\n${CAMERA}`,
  ];
  for (const code of strange) {
    const error = await makePreviz(code, { shots: shotsOf(2), aspect: ASPECT }).catch((e) => e);
    expect(error, code.slice(0, 40)).toBeInstanceOf(PrevizCodeError);
    expect(error.message.length).toBeGreaterThan(0);
  }
  // 换掉自带的 JSON 不影响取结果。
  const swapped = `${CAMERA}\nglobalThis.JSON = null`;
  expect(await problemOf(swapped)).toBe('做成了');
});

test('排着的、正在算的，都能马上停；排得太多就说明，停掉的把位置让出来', async () => {
  const forever = 'Array.prototype.indexOf.call({ length: 2 ** 53 - 1 }, 1)';
  const given = { shots: shotsOf(2), aspect: ASPECT };
  const controller = new AbortController();
  const started = performance.now();
  const all = Array.from({ length: 7 }, () =>
    makePreviz(forever, given, controller.signal).then(
      () => '做成了',
      (error: Error) => (error instanceof TooBusyError ? '太多' : error.message),
    ),
  );
  setTimeout(() => controller.abort(new Error('停下')), 500);
  expect((await Promise.all(all)).toSorted()).toEqual(
    [...Array(5).fill('停下'), '太多', '太多'].toSorted(),
  );
  expect(performance.now() - started).toBeLessThan(5000);
  await expect(makePreviz(CAMERA, given, controller.signal)).rejects.toThrow('停下');
  expect(await run('1 + 1')).toBe('2');
});

test('同一份代码每次做出来都一样，随机数也是', async () => {
  const code = `rocks([-5, -5], [5, -4])\nperson('甲').run([0, 2], [3, Math.random()])\n${CAMERA}`;
  const given = { shots: shotsOf(2), aspect: ASPECT };
  const [one, other] = await Promise.all([makePreviz(code, given), makePreviz(code, given)]);
  expect(Buffer.compare(one.track, other.track)).toBe(0);
});
