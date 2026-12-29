import {
  type Breakdown,
  type BreakdownContent,
  type BreakdownOperation,
  linesOf,
  SAMPLE_SCRIPT,
  shotsOf,
} from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { expectSound, randomOperation } from '../../../test/support/breakdowns.ts';
import { createRandom } from '../../../test/support/random.ts';
import {
  runBreakdowns,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { BreakdownEditing } from '../../web/src/script/breakdown-editing.ts';
import {
  changeLine,
  changeShot,
  findClashes,
  NO_EDITS,
  type ShotEdits,
  shownShot,
  toOperations,
} from '../../web/src/script/shot-edits.ts';

/**
 * 剧本页真正的保存逻辑，接上真的接口和数据库，只有网络是假的：可以丢掉请求，也可以在服务器做完之后
 * 丢掉回答，还可以在请求到达之前先让别处改一下。
 */

let studio: Studio;
let me: ScriptClient;
/** 接下来几次请求各怎么样，用完之后都正常。 */
const network: ('lose request' | 'lose response' | 'fail' | (() => Promise<unknown>))[] = [];

beforeAll(async () => {
  studio = await startStudio();
  me = scriptClient(await studio.signedIn('owner', 'admin'));
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const fate = network.shift();
    if (fate === 'lose request') throw new TypeError('断网了');
    if (fate === 'fail') return new Response('网关出错', { status: 502 });
    if (typeof fate === 'function') await fate();
    const response = await me.send(init.method as 'GET', path, {
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    if (fate === 'lose response') throw new TypeError('断网了');
    return new Response(response.body, { status: response.statusCode });
  });
});
afterEach(() => {
  expect(network).toEqual([]);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await studio.stop();
});
async function newDraft(text: string = SAMPLE_SCRIPT.text): Promise<Breakdown> {
  const work = await me.newWork();
  const { episodes } = await me.paste(work.id, text);
  const [first] = episodes;
  await me.submit(work.id, [first?.id ?? '']);
  await runBreakdowns(studio);
  return me.latest(first?.id ?? '');
}
const open = async (id: string) => new BreakdownEditing(await me.readBreakdown(id));
/** 在别处改一下，不经过这一页的网络。 */
const elsewhere = async (id: string, ...operations: BreakdownOperation[]) =>
  me.edit(await me.readBreakdown(id), ...operations);

const act = (shotId: string, action: string): BreakdownOperation => ({
  type: 'edit_shot',
  shotId,
  changes: { action },
});
const title = (text: string): BreakdownOperation => ({ type: 'edit_title', title: text });
const at = <T>(items: readonly T[], index: number): T => {
  const item = items[index];
  if (item === undefined) throw new Error(`没有第 ${index} 个`);
  return item;
};
const actionOf = (content: BreakdownContent, id: string) =>
  shotsOf(content).find((shot) => shot.id === id)?.action;
/** 页面显示的、页面以为存好的，都和服务器上的一样，也没有还没存的。 */
async function expectSaved(page: BreakdownEditing) {
  const { content, saved, queue, unsent } = page.getState();
  expect([queue, unsent]).toEqual([[], null]);
  const server = await me.readBreakdown(saved.id);
  expect(saved.version).toBe(server.version);
  expect(content).toEqual(server.content);
  return server;
}

// ---- 冲突 ----

test('别处改了别的地方：写明没有存上的内容，可以在最新的上面再做一次，两边的都在', async () => {
  const draft = await newDraft();
  const [first, second] = shotsOf(draft.content);
  const page = await open(draft.id);
  await elsewhere(draft.id, act(first?.id ?? '', '别处写的'));
  page.run([act(second?.id ?? '', '我写的')]);
  await page.settle();
  const { lost, content } = page.getState();
  expect(lost?.text).toContain('在别处改过');
  expect(lost?.steps).toEqual(['镜头 2：动作“我写的”']);
  expect(actionOf(content, second?.id ?? '')).toBe(second?.action);
  page.redoLost();
  expect(page.getState().lost).toBeNull();
  expect(await page.settle()).not.toBeNull();
  const server = await expectSaved(page);
  expect(
    shotsOf(server.content)
      .slice(0, 2)
      .map((shot) => shot.action),
  ).toEqual(['别处写的', '我写的']);
});

test('同一个镜头两边都改了：不提供再做一次；提示一直留着，新的修改清不掉，看过之前不能确认', async () => {
  const draft = await newDraft();
  const [first, second] = shotsOf(draft.content);
  const page = await open(draft.id);
  await elsewhere(draft.id, act(first?.id ?? '', '别处写的'));
  page.run([act(first?.id ?? '', '我写的')]);
  await page.settle();
  expect(page.getState().lost).toMatchObject({ steps: ['镜头 1：动作“我写的”'], redo: null });
  expect(page.run([act(second?.id ?? '', '接着写的')])).toBe(true);
  expect(await page.settle()).toBeNull();
  expect(page.getState().lost?.steps).toEqual(['镜头 1：动作“我写的”']);
  const server = await expectSaved(page);
  expect(actionOf(server.content, first?.id ?? '')).toBe('别处写的');
  expect(actionOf(server.content, second?.id ?? '')).toBe('接着写的');
  page.dismissLost();
  expect(await page.settle()).not.toBeNull();
});

test('看到提示之后又改了同一个镜头：不能再照样做，会盖掉后写的', async () => {
  const draft = await newDraft();
  const [first] = shotsOf(draft.content);
  const page = await open(draft.id);
  await elsewhere(draft.id, title('别处'));
  page.run([act(first?.id ?? '', '先写的')]);
  await page.settle();
  expect(page.getState().lost?.redo).not.toBeNull();
  page.run([act(first?.id ?? '', '后写的')]);
  page.redoLost();
  await page.settle();
  expect(page.getState()).toMatchObject({
    problem: expect.stringContaining('自己改'),
    lost: { steps: ['镜头 1：动作“先写的”'], redo: null },
  });
  expect(actionOf((await expectSaved(page)).content, first?.id ?? '')).toBe('后写的');
});

test('新加的镜头和写在里面的字，别处也正好加了一个：都写出来，不会改到别处加的那个', async () => {
  const draft = await newDraft();
  const { content } = draft;
  const [scene, other] = content.scenes;
  const added = `shot${content.nextId}`;
  const page = await open(draft.id);
  network.push(async () => {
    const seen = await elsewhere(draft.id, {
      type: 'add_shot',
      sceneId: other?.id ?? '',
      after: null,
      paragraphs: [],
    });
    await me.edit(seen, act(added, '别处写的'));
  });
  page.run([{ type: 'add_shot', sceneId: scene?.id ?? '', after: null, paragraphs: [] }]);
  page.run([act(added, '我写的')]);
  await page.settle();
  expect(page.getState().lost).toMatchObject({
    steps: ['第 1 场里加一个镜头', '镜头 1：动作“我写的”'],
    redo: null,
  });
  expect(actionOf((await expectSaved(page)).content, added)).toBe('别处写的');
});

test('只有一步、但会新建东西的，也不提供再做一次', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  await elsewhere(draft.id, title('别处'));
  page.run([{ type: 'add_character', name: '新来的' }]);
  await page.settle();
  expect(page.getState().lost).toMatchObject({ steps: ['加角色“新来的”'], redo: null });
});

test('合并时，“下一个”在别处变了：不提供再做一次，不会把别处新加的合并进来', async () => {
  const draft = await newDraft();
  const [scene] = draft.content.scenes;
  const [first, second] = scene?.shots ?? [];
  const sceneId = scene?.id ?? '';
  const shotId = first?.id ?? '';
  for (const [mine, other, isSafe] of [
    [
      { type: 'merge_shot', shotId },
      { type: 'add_shot', sceneId, after: shotId, paragraphs: [] },
      false,
    ],
    [{ type: 'merge_shot', shotId }, act(second?.id ?? '', '别处改的'), false],
    [
      { type: 'merge_scene', sceneId },
      { type: 'add_scene', after: sceneId, location: '新' },
      false,
    ],
    [{ type: 'merge_shot', shotId }, { type: 'edit_props', props: ['信'] }, true],
    [{ type: 'merge_scene', sceneId }, { type: 'edit_props', props: ['信'] }, true],
  ] satisfies [BreakdownOperation, BreakdownOperation, boolean][]) {
    const page = await open((await newDraft()).id);
    await elsewhere(page.getState().saved.id, other);
    page.run([mine]);
    await page.settle();
    const { lost } = page.getState();
    expect([mine.type, other.type, lost?.redo != null]).toEqual([mine.type, other.type, isSafe]);
  }
});

test('不要一段：别处刚把它放进镜头时，不提供再做一次', async () => {
  const draft = await newDraft();
  const shot = at(shotsOf(draft.content), 1);
  const paragraph = at(shot.paragraphs, 0);
  const seen = await elsewhere(draft.id, { type: 'unplace_paragraph', paragraph, shotId: shot.id });
  const page = await open(draft.id);
  await me.edit(seen, { type: 'place_paragraphs', paragraphs: [paragraph], shotId: shot.id });
  page.run([{ type: 'skip_paragraphs', paragraphs: [paragraph], skipped: true }]);
  await page.settle();
  expect(page.getState().lost).toMatchObject({ redo: null });
  expect(page.getState().lost?.steps).toHaveLength(1);
});

test('别处已经确认：不能再改，没有存上的写出来', async () => {
  const draft = await me.settle(await newDraft());
  const page = await open(draft.id);
  await me.confirm(draft);
  page.run([title('晚了')]);
  await page.settle();
  const { lost, saved, gone } = page.getState();
  expect(lost).toMatchObject({ steps: ['标题改成“晚了”'], redo: null });
  expect(lost?.text).toContain('已经在别处确认');
  expect([saved.confirmed !== null, gone]).toEqual([true, false]);
  expect(page.run([title('再改')])).toBe(false);
});

// ---- 没收到回答 ----

test('存好了、只是没收到回答：查清楚之后当作存好，不提示，也不会做两遍', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  const [first] = shotsOf(draft.content);
  network.push('lose response');
  page.run([{ type: 'merge_shot', shotId: first?.id ?? '' }]);
  page.run([title('后一步')]);
  await page.settle();
  expect(page.getState()).toMatchObject({ lost: null, problem: null });
  const server = await expectSaved(page);
  expect(server.version).toBe(3);
  expect(shotsOf(server.content)).toHaveLength(shotsOf(draft.content).length - 1);
  await Promise.all([page.undo(), page.undo()]);
  expect((await expectSaved(page)).content).toEqual(draft.content);
});

test('查也查不到：说不确定，期间不能接着改而且说明原因；再保存一次只做一遍', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  const [first] = shotsOf(draft.content);
  network.push('lose response', 'fail');
  page.run([{ type: 'merge_shot', shotId: first?.id ?? '' }]);
  expect(await page.settle()).toBeNull();
  expect(page.getState().unsent).toContain('不确定');
  expect(page.run([title('期间')])).toBe(false);
  await page.undo();
  expect(page.getState().problem).toContain('再保存一次');
  expect(page.getState().unsent).toContain('不确定');
  await page.resend();
  const server = await expectSaved(page);
  expect(shotsOf(server.content)).toHaveLength(shotsOf(draft.content).length - 1);
  expect(server.version).toBe(2);
});

test('存好了没收到回答，之后别处又改过：说已经存上，不会再做一遍，后面没发出的写出来', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  const [first] = shotsOf(draft.content);
  network.push('lose response', 'fail');
  page.run([{ type: 'merge_shot', shotId: first?.id ?? '' }]);
  page.run([title('后一步')]);
  await page.settle();
  await elsewhere(draft.id, title('别处'));
  await page.resend();
  const { lost } = page.getState();
  expect(lost?.text).toContain('已经存上了');
  expect(lost).toMatchObject({ steps: ['标题改成“后一步”'], redo: null });
  const server = await expectSaved(page);
  expect(server.content.title).toBe('别处');
  expect(shotsOf(server.content)).toHaveLength(shotsOf(draft.content).length - 1);
});

test('请求没有发到：说还没有存上，再保存一次就好', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  network.push('lose request');
  page.run([title('改过')]);
  await page.settle();
  expect(page.getState().unsent).toContain('还没有存上');
  expect((await me.readBreakdown(draft.id)).content.title).toBe(draft.content.title);
  await page.resend();
  expect((await expectSaved(page)).content.title).toBe('改过');
});

test('撤销没收到回答：再保存一次之后，位置和内容都对', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  for (const text of ['甲', '乙']) page.run([title(text)]);
  await page.settle();
  network.push('lose response', 'fail');
  await page.undo();
  expect(page.getState().unsent).not.toBeNull();
  await page.resend();
  expect((await expectSaved(page)).content.title).toBe('甲');
  await page.undo();
  expect((await expectSaved(page)).content).toEqual(draft.content);
  expect(page.canUndo).toBe(false);
  await page.redo();
  await page.redo();
  expect((await expectSaved(page)).content.title).toBe('乙');
  expect(page.canRedo).toBe(false);
});

// ---- 撤销和检查 ----

test('刚改完还没存好就撤销：马上看到原来的样子；连着按几次就退几步，之后能接着改', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  for (const text of ['甲', '乙', '丙']) page.run([title(text)]);
  expect(page.canUndo).toBe(true);
  void page.undo();
  expect(page.getState().content.title).toBe('乙');
  void page.undo();
  expect(page.getState().content.title).toBe('甲');
  void page.redo();
  expect(page.getState().content.title).toBe('乙');
  expect(page.run([title('丁')])).toBe(true);
  await page.settle();
  expect((await expectSaved(page)).content.title).toBe('丁');
  expect(page.canRedo).toBe(false);
  void page.undo();
  await page.settle();
  expect((await expectSaved(page)).content.title).toBe('乙');
});

test('刷新之后，还能撤销刷新之前在这里做的：等看到内容才能改，说明原因', async () => {
  const draft = await newDraft();
  const before = await open(draft.id);
  before.run([title('以前改的')]);
  await before.settle();
  const page = await open(draft.id);
  const undone = page.undo();
  expect(page.isReverting).toBe(true);
  expect(page.run([title('太早')])).toBe(false);
  expect(page.getState().problem).toContain('请等一下');
  await undone;
  expect((await expectSaved(page)).content).toEqual(draft.content);
});

test('撤销只撤在这里做的：别处改过之后，之前的撤不了，说明原因；之后做的照样能撤', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  page.run([title('我改的')]);
  await page.settle();
  const [first] = shotsOf(draft.content);
  const merged = await elsewhere(draft.id, { type: 'merge_shot', shotId: first?.id ?? '' });
  page.adopt(merged);
  expect([page.canUndo, page.isUndoBlocked]).toEqual([false, true]);
  await page.undo();
  expect(page.getState().problem).toContain('不是在这个页面里做的');
  expect((await expectSaved(page)).content).toEqual(merged.content);

  page.run([title('又改的')]);
  expect(page.getState().problem).toBeNull();
  await page.undo();
  expect((await expectSaved(page)).content).toEqual(merged.content);
  await page.undo();
  expect((await expectSaved(page)).content).toEqual(merged.content);
  await page.redo();
  expect((await expectSaved(page)).content.title).toBe('又改的');
  // 一打开，最近一次就是别处改的，也一样。
  await elsewhere(draft.id, title('别处改的'));
  const reopened = await open(draft.id);
  expect([reopened.canUndo, reopened.isUndoBlocked]).toEqual([false, true]);
  // 还没有人改过的，没有可以撤销的，也没有什么要说明。
  const fresh = await open((await newDraft()).id);
  expect([fresh.canUndo, fresh.isUndoBlocked]).toEqual([false, false]);
});

test('服务器不收的内容，做之前就说清楚，页面不变，也不发出去', async () => {
  const draft = await newDraft();
  const page = await open(draft.id);
  expect(page.tryRun([{ type: 'edit_props', props: ['长'.repeat(51)] }])).toContain('最多 50');
  expect(page.tryRun([act('shot999', '没有这个镜头')])).toContain('不在了');
  expect(page.getState().queue).toEqual([]);
  expect((await expectSaved(page)).version).toBe(1);
});

// ---- 改写的表单 ----

const THREE = '1-1 站台 夜 外\n陆沉推开门。\n陆沉：走吧。\n林晚坐下。';

test('表单开着时镜头在别处变了：只存自己改过的字段；同一个字段两边都改了，要选一个', async () => {
  const draft = await newDraft(THREE);
  const page = await open(draft.id);
  const shotNow = () => {
    const { content } = page.getState();
    const shot = shotsOf(content).find((one) => one.lines.length > 0);
    if (!shot) throw new Error('没有有台词的镜头');
    return { content, shot, line: at(shot.lines, 0) };
  };
  const { shot, line } = shotNow();
  let edits: ShotEdits = changeShot(shot, NO_EDITS, { action: '我写的' });
  edits = changeLine(line, edits, { tone: '小声' });
  // 右边的提醒把时长延长了，动作也在别处改了。
  page.run([
    { type: 'edit_shot', shotId: shot.id, changes: { durationMs: 6000, action: '别处写的' } },
  ]);
  const changed = shotNow();
  expect(shownShot(changed.shot, edits)).toMatchObject({ duration: '6', action: '我写的' });
  const clashes = findClashes(page.source, changed.content, changed.shot, edits);
  expect(clashes.map(({ label, mine, theirs }) => [label, mine, theirs])).toEqual([
    ['动作', '我写的', '别处写的'],
  ]);
  const theirs = at(clashes, 0).takeTheirs();
  expect(toOperations(changed.content, changed.shot, theirs)).toEqual([
    { type: 'edit_line', lineId: line.id, changes: { tone: '小声' } },
  ]);
  const mine = at(clashes, 0).keepMine();
  expect(findClashes(page.source, changed.content, changed.shot, mine)).toEqual([]);
  expect(page.tryRun(toOperations(changed.content, changed.shot, mine))).toBeNull();
  await page.settle();
  await expectSaved(page);
  expect(shotNow()).toMatchObject({
    shot: { action: '我写的', durationMs: 6000 },
    line: { tone: '小声' },
  });
});

test('表单开着时台词挪到了别的镜头、或者没有了：挪走的照样存，没有了的说明白', async () => {
  const draft = await newDraft(THREE);
  const page = await open(draft.id);
  const line = at(linesOf(draft.content), 0);
  const shot = at(
    shotsOf(draft.content).filter((one) => one.lines.includes(line)),
    0,
  );
  const other = at(
    shotsOf(draft.content).filter((one) => one !== shot),
    0,
  );
  const edits = changeLine(line, NO_EDITS, { tone: '小声' });
  page.run([{ type: 'move_line', lineId: line.id, shotId: other.id }]);
  const moved = page.getState().content;
  expect(toOperations(moved, shot, edits)).toMatchObject([{ type: 'edit_line', lineId: line.id }]);
  page.run([{ type: 'remove_line', lineId: line.id }]);
  const removed = page.getState().content;
  expect(toOperations(removed, shot, edits)).toEqual([]);
  const [clash] = findClashes(page.source, removed, shot, edits);
  expect(clash?.theirs).toBeNull();
  expect(clash && findClashes(page.source, removed, shot, clash.takeTheirs())).toEqual([]);
  await page.settle();
});

// ---- 随机 ----

describe('随便改、撤销、断网、丢回答、别处同时改：页面和服务器始终一致，每一步要么存了一次，要么写了出来', () => {
  const seen = { saved: 0, lost: 0, unsent: 0, undone: 0, clashed: 0 };
  test.each([0, 1, 2, 3, 4, 5])('第 %i 种', async (seed) => {
    const random = createRandom(seed);
    const { chance, int, pick } = random;
    const draft = await newDraft(at(Object.values(SCRIPTS), seed));
    const page = await open(draft.id);
    const { source } = page;
    for (let step = 0; step < 40; step += 1) {
      const where = [seed, step];
      const fate = random.next();
      if (fate < 0.15) network.push('lose response', ...(chance(0.5) ? ['fail' as const] : []));
      else if (fate < 0.25) network.push('lose request');
      else if (fate < 0.4) network.push(() => elsewhere(draft.id, title(`别处 ${step}`)));
      const pending = new Set<string>();
      const note = () => {
        for (const { saveId } of page.getState().queue) pending.add(saveId);
      };
      // 正在改写的镜头，写的动作每次都不同。
      const shots = shotsOf(page.getState().content);
      const shot = chance(0.3) && shots.length > 0 ? pick(shots) : undefined;
      const text = `写的 ${seed}-${step}`;
      const edits = shot && changeShot(shot, NO_EDITS, { action: text });
      for (let burst = 1 + int(3); burst > 0; burst -= 1) {
        if (chance(0.2)) {
          void (chance(0.6) ? page.undo() : page.redo());
          seen.undone += 1;
        } else page.run([randomOperation(random, source, page.getState().content)]);
        note();
      }
      // 表单开着的时候，同一个镜头也改了。
      if (shot && chance(0.4)) page.run([act(shot.id, '右边改的')]);
      note();
      const current = page.getState().content;
      const live = shotsOf(current).find((one) => one.id === shot?.id);
      if (live && edits) {
        const [clash] = findClashes(source, current, live, edits);
        if (clash) seen.clashed += 1;
        const wanted = toOperations(current, live, clash ? clash.keepMine() : edits);
        if (page.tryRun(wanted) === null)
          expect(actionOf(page.getState().content, live.id)).toBe(text);
        note();
      }
      if (pending.size === 0) network.length = 0;
      await page.settle();
      while (page.getState().unsent) {
        seen.unsent += 1;
        await page.resend();
      }
      network.length = 0;
      const { lost } = page.getState();
      const server = await expectSaved(page);
      expectSound(source, server.content, where);
      const stored = server.history.map((one) => one.saveId).filter((id) => pending.has(id));
      expect([where, new Set(stored).size]).toEqual([where, stored.length]);
      seen.saved += stored.length;
      // 没有存上的都写了出来，存上了的不会说没存。
      const missing = pending.size - stored.length;
      expect([where, missing > 0]).toEqual([where, (lost?.steps.length ?? 0) > 0]);
      seen.lost += missing;
      page.dismissLost();
    }
    await page.revert(1);
    expect((await expectSaved(page)).content).toEqual(draft.content);
  });
  test('每一种情况都真的遇到过', () => {
    for (const [name, count] of Object.entries(seen)) {
      expect([name, count > 5]).toEqual([name, true]);
    }
  });
});

describe('服务说别处改过', () => {
  test('手上没有还没存的：直接换成最新的，接着改不冲突，撤销只到别处改的那一版', async () => {
    const draft = await newDraft();
    const page = await open(draft.id);
    const shotId = at(shotsOf(draft.content), 0).id;
    page.adopt(await elsewhere(draft.id, act(shotId, '别处写的')));
    expect(actionOf(page.getState().content, shotId)).toBe('别处写的');
    page.run([title('接着改的')]);
    await page.settle();
    await expectSaved(page);
    expect(page.getState().lost).toBeNull();
    await page.undo();
    await page.undo();
    expect(actionOf((await expectSaved(page)).content, shotId)).toBe('别处写的');
  });

  test('正在存的时候不换；比手上旧的不换；在别处确认了，也马上知道', async () => {
    const draft = await newDraft();
    const page = await open(draft.id);
    const old = await me.readBreakdown(draft.id);
    page.run([title('正在存')]);
    expect(page.isSettled).toBe(false);
    page.adopt({ ...old, version: old.version + 5 });
    expect(page.getState().content.title).toBe('正在存');
    await page.settle();
    expect(page.isSettled).toBe(true);
    page.adopt(old);
    expect(page.getState().content.title).toBe('正在存');
    const { saved } = page.getState();
    const confirmed = { episodeId: crypto.randomUUID(), at: new Date().toISOString(), by: '别人' };
    page.adopt({ ...saved, confirmed });
    expect(page.getState().saved.confirmed).toEqual(confirmed);
  });
});
