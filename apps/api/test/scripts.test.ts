import {
  readSource,
  SAMPLE_SCRIPT,
  splitEpisodes,
  splitParagraphs,
  type WorkSummary,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { makeDocx } from '../../../test/support/docx.ts';
import {
  runBreakdowns,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';

let studio: Studio;
let me: ScriptClient;
beforeAll(async () => {
  studio = await startStudio();
  me = scriptClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

const paragraphsOf = async (episodeId: string) => (await me.readEpisode(episodeId)).paragraphs;

/** 导入并拆好一集。 */
async function draftOf(text: string = SAMPLE_SCRIPT.text, workId?: string) {
  const work = workId ? { id: workId } : await me.newWork();
  const script = await me.paste(work.id, text);
  const episodeIds = script.episodes.map((episode) => episode.id);
  await me.submit(work.id, episodeIds);
  await runBreakdowns(studio);
  return { work, episodeIds, draft: await me.latest(episodeIds[0] ?? '') };
}

// ---- 导入 ----

test('粘贴：原文一个字都不改，按段落编号；重试只保存一次', async () => {
  const work = await me.newWork();
  const requestId = crypto.randomUUID();
  const text = `\n　　${SCRIPTS.多集}  \r\n`;
  const first = await me.tryPaste(work.id, text, requestId);
  const second = await me.tryPaste(work.id, text, requestId);
  expect([first.statusCode, second.statusCode]).toEqual([201, 200]);
  const script = first.json();
  expect(second.json()).toEqual(script);
  expect(script.episodes.map((one: { title: string }) => one.title)).toEqual([
    '离家',
    '进城',
    '重逢',
  ]);
  const kept = [];
  for (const { id } of script.episodes) kept.push(...(await paragraphsOf(id)));
  expect(kept).toEqual(splitParagraphs(text));
  const saved = await studio.db.selectFrom('scripts').select('content').execute();
  expect(saved).toEqual([{ content: text }]);
  expect((await me.readScripts(work.id)).scripts).toHaveLength(1);
});

test('上传 docx 和 GBK 的 txt；文件名里的集名也认', async () => {
  const work = await me.newWork();
  const text = '1-1 站台 夜 外\n陆沉：这么晚，还有车吗？';
  const docx = await me.tryUpload(work.id, makeDocx(text), '第 1 集 重逢.docx');
  expect([docx.statusCode, docx.json()]).toMatchObject([
    201,
    { name: '第 1 集 重逢.docx', format: 'docx', notes: [], episodes: [{ title: '重逢' }] },
  ]);
  const gbk = Buffer.from('c2bdb3c1a3bad7dfb0c9a1a3', 'hex');
  const txt = await me.tryUpload(work.id, gbk, '剧本.txt');
  expect(await paragraphsOf(txt.json().episodes[0].id)).toEqual(['陆沉：走吧。']);
});

test('不能导入的说明原因，什么都不保存', async () => {
  const work = await me.newWork();
  const problems = [
    [await me.tryPaste(work.id, ' \n\t'), 400, 'invalid_input', '里面没有文字'],
    [await me.tryPaste(work.id, '坏\0字符'), 400, 'invalid_input', '无法保存的字符'],
    [await me.tryPaste(work.id, '坏\ud800字符'), 400, 'invalid_input', '无法保存的字符'],
    [await me.tryPaste(work.id, '长'.repeat(8001)), 400, 'invalid_input', '剧本有 8001 字'],
    [await me.tryPaste(work.id, '长'.repeat(300_001)), 400, 'invalid_input', '最多 30 万字'],
    [await me.tryPaste(work.id, '长'.repeat(700_000)), 413, 'file_too_large', '太大'],
    [
      await me.tryUpload(work.id, Buffer.from('PK\x03\x04坏的'), 'a.docx'),
      400,
      'unreadable_file',
      '打不开',
    ],
    [
      await me.tryUpload(work.id, Buffer.alloc(10 * 1024 * 1024 + 1, 0x41), 'a.txt'),
      413,
      'file_too_large',
      '太大',
    ],
    [await me.tryUpload(crypto.randomUUID(), Buffer.from('雨'), 'a.txt'), 404, 'not_found', '作品'],
  ] as const;
  for (const [response, status, error, message] of problems) {
    expect([response.statusCode, response.json()]).toMatchObject([
      status,
      { error, message: expect.stringContaining(message) },
    ]);
  }
  expect((await me.readScripts(work.id)).scripts).toEqual([]);
});

// ---- 提交 ----

test('没有预算上限也能拆，每集一个任务；重复提交只执行一次；正在拆的不能再提交', async () => {
  const work = await me.newWork();
  const { episodes } = await me.paste(work.id, SCRIPTS.多集 ?? '');
  const ids = episodes.map((episode) => episode.id);
  const requestId = crypto.randomUUID();
  const [first, second] = await Promise.all([
    me.trySubmit(work.id, ids, requestId),
    me.trySubmit(work.id, ids, requestId),
  ]);
  expect([first.statusCode, second.statusCode].every((code) => code < 300)).toBe(true);
  const pending = await me.trySubmit(work.id, ids.slice(0, 1));
  expect([pending.statusCode, pending.json().error]).toEqual([409, 'not_ready']);
  await runBreakdowns(studio);
  const { scripts, budget, model } = await me.readScripts(work.id);
  expect(model).toMatchObject({ simulated: true, priced: false });
  expect(budget.limitCents).toBeNull();
  for (const episode of scripts[0]?.episodes ?? []) {
    expect(episode.job).toMatchObject({
      kind: 'breakdown',
      status: 'succeeded',
      costCents: 0,
      shotNumber: null,
      text: episode.title,
      usage: { inputTokens: expect.any(Number) },
    });
    expect(episode.breakdowns).toHaveLength(1);
  }
  const jobs = (await me.send('GET', `/api/works/${work.id}/jobs`)).json().jobs;
  expect(jobs).toHaveLength(3);
});

test('模型变了、集不属于这部作品时，不提交', async () => {
  const [one, other] = [await me.newWork(), await me.newWork()];
  const { episodes } = await me.paste(one.id, '雨。');
  const ids = episodes.map((episode) => episode.id);
  const changed = await me.send('POST', `/api/works/${one.id}/breakdowns`, {
    body: { requestId: crypto.randomUUID(), fingerprint: '0'.repeat(64), scriptEpisodeIds: ids },
  });
  expect([changed.statusCode, changed.json().error]).toEqual([409, 'quote_changed']);
  expect((await me.trySubmit(other.id, ids)).statusCode).toBe(404);
  expect((await me.readEpisode(ids[0] ?? '')).jobs).toEqual([]);
});

test('顶栏的摘要写明剧本每一集做到哪里', async () => {
  const work = await me.newWork();
  const summary = async () => {
    const response = await me.send('GET', `/api/works/${work.id}/summary`);
    return (response.json() as WorkSummary).scripts;
  };
  const states = async () => (await summary()).map(({ title, state }) => [title, state]);
  const { episodes } = await me.paste(work.id, SCRIPTS.多集 ?? '');
  const ids = episodes.map((episode) => episode.id);
  expect(await summary()).toEqual([
    { id: ids[0], order: 1, title: '离家', state: 'new', episodeId: null },
    { id: ids[1], order: 2, title: '进城', state: 'new', episodeId: null },
    { id: ids[2], order: 3, title: '重逢', state: 'new', episodeId: null },
  ]);
  await me.submit(work.id, ids.slice(0, 2));
  expect((await states()).map(([, state]) => state)).toEqual(['splitting', 'splitting', 'new']);
  await runBreakdowns(studio);
  const episode = await me.confirm(await me.latest(ids[0] ?? ''));
  expect((await summary()).slice(0, 2)).toMatchObject([
    { state: 'confirmed', episodeId: episode.id },
    { state: 'draft', episodeId: null },
  ]);
  // 确认过的再拆一次，仍然算确认过；新导入的一份排在前面。
  await me.submit(work.id, ids.slice(0, 1));
  await me.paste(work.id, '雨。');
  expect(await states()).toEqual([
    ['', 'new'],
    ['离家', 'confirmed'],
    ['进城', 'draft'],
    ['重逢', 'new'],
  ]);
  await runBreakdowns(studio);
});

// ---- 改拆分稿 ----

test('改完存成新的一版；退回之后和当时完全一样，还能再退回来', async () => {
  const { draft } = await draftOf();
  const [scene] = draft.content.scenes;
  const [one, two] = scene?.shots ?? [];
  if (!one || !two) throw new Error('没有镜头');
  const merged = await me.edit(draft, { type: 'merge_shot', shotId: one.id });
  const removed = await me.edit(merged, { type: 'remove_shot', shotId: one.id });
  expect(removed.version).toBe(3);
  expect(removed.issues.map((issue) => issue.code)).toContain('uncovered');
  const back = await me.revert(removed, 1);
  expect(back.content).toEqual(draft.content);
  expect((await me.revert(back, 3)).content).toEqual(removed.content);
  const { history } = await me.readBreakdown(draft.id);
  expect(history.map(({ version, label }) => [version, label])).toEqual([
    [5, '退回到第 3 版'],
    [4, '退回到第 1 版'],
    [3, '删除镜头'],
    [2, '合并镜头'],
    [1, '拆好时的样子'],
  ]);
  expect((await me.tryRevert(removed, 99)).statusCode).toBe(409);
  expect((await me.tryRevert(await me.readBreakdown(draft.id), 99)).statusCode).toBe(400);
});

test('两个页面同时改：只有一个成功，另一个收到最新的内容', async () => {
  const { draft } = await draftOf();
  const responses = await Promise.all(
    ['一', '二', '三'].map((title) => me.tryEdit(draft, { type: 'edit_title', title })),
  );
  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409, 409]);
  const latest = await me.readBreakdown(draft.id);
  expect(latest.version).toBe(2);
  for (const response of responses.filter((one) => one.statusCode === 409)) {
    expect(response.json()).toMatchObject({ error: 'version_conflict', latest });
  }
});

test('做不了的操作和不认识的内容都拒绝，不写入', async () => {
  const { draft } = await draftOf();
  const attempts: object[] = [
    { type: 'merge_shot', shotId: 'shot9999' },
    { type: 'place_paragraphs', paragraphs: [999], shotId: draft.content.scenes[0]?.shots[0]?.id },
    { type: 'edit_line', lineId: 'line1', changes: { text: '改台词' } },
    { type: 'replace_content', content: {} },
    { type: 'edit_scene', sceneId: draft.content.scenes[0]?.id, changes: {} },
  ];
  for (const operation of attempts) {
    const response = await me.tryEdit(draft, operation as never);
    expect([operation, response.statusCode]).toEqual([operation, 400]);
  }
  expect((await me.readBreakdown(draft.id)).version).toBe(1);
});

test('重新拆得到新的一份，旧的还在', async () => {
  const { work, episodeIds, draft } = await draftOf();
  const edited = await me.edit(draft, { type: 'edit_title', title: '改过的' });
  await me.submit(work.id, episodeIds);
  await runBreakdowns(studio);
  const { breakdowns } = await me.readEpisode(episodeIds[0] ?? '');
  expect(breakdowns).toHaveLength(2);
  expect(breakdowns[1]).toMatchObject({ id: draft.id, version: 2 });
  expect((await me.readBreakdown(draft.id)).content).toEqual(edited.content);
});

// ---- 整个流程 ----

test.each(Object.entries(SCRIPTS))(
  '%s：导入、拆分、核对、确认，台词和原文一字不差',
  async (_name, text) => {
    const work = await me.newWork();
    const script = await me.paste(work.id, text);
    await me.submit(
      work.id,
      script.episodes.map((episode) => episode.id),
    );
    await runBreakdowns(studio);
    const expected = splitEpisodes(text);
    expect(script.episodes).toHaveLength(expected.length);
    for (const [index, { id }] of script.episodes.entries()) {
      const { paragraphs, content, problems, issues } = await me.latest(id);
      expect(problems).toEqual([]);
      expect(paragraphs).toEqual(expected[index]?.paragraphs);
      expect(issues.filter((issue) => issue.code === 'uncovered')).toEqual([]);
      const episode = await me.confirm(await me.settle(await me.latest(id)));
      expect(episode.order).toBe(index + 1);
      expect(episode.scenes.length).toBe(content.scenes.length);

      const lines = await studio.db
        .selectFrom('lines')
        .innerJoin('shots', 'shots.id', 'lines.shot_id')
        .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
        .select('lines.text')
        .where('scenes.episode_id', '=', episode.id)
        .orderBy('scenes.position')
        .orderBy('shots.position')
        .orderBy('lines.position')
        .execute();
      const spoken = readSource(paragraphs).infos.flatMap(({ speech, quotes }, at) =>
        [...speech, ...quotes].map(({ start, end }) => paragraphs[at]?.slice(start, end)),
      );
      expect(lines.map((line) => line.text).join('')).toBe(spoken.join(''));
    }
  },
);
