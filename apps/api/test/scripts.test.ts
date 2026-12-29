import { createSimulatedTextModel } from '@green-fruit/models/simulated-text';
import {
  type Breakdown,
  linesOf,
  lineText,
  readSource,
  SAMPLE_SCRIPT,
  splitEpisodes,
  splitParagraphs,
  type WorkSummary,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { expectSound } from '../../../test/support/breakdowns.ts';
import { leaveWhileReading } from '../../../test/support/disconnect.ts';
import { documentXml, docxOf, makeDocx } from '../../../test/support/docx.ts';
import { correctAnswer, MARKED_SCRIPTS, saidIn } from '../../../test/support/marked-scripts.ts';
import {
  runBreakdowns,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';

import { QUEUE_MAX } from '../src/script-file-thread.ts';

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
    [
      await me.tryPaste(work.id, `EP${' '.repeat(9000)}长`),
      400,
      'invalid_input',
      '剧本有 9003 字（空格也算，有 9000 个），一集最多 8000 字。请删掉多余的空格',
    ],
    [
      await me.tryPaste(work.id, '长 '.repeat(9000)),
      400,
      'invalid_input',
      '有 9000 个），一集最多 8000 字。请加上“第 1 集”',
    ],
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

test('读一份很费时间的 docx 时，别的请求照常回答', async () => {
  const work = await me.newWork();
  const body = '<a>'.repeat(90) + '<w:t/>'.repeat(900_000) + '</a>'.repeat(90);
  const slow = docxOf(documentXml(body));
  // 测试和接口服务在同一个进程里，只量请求要多久的话，服务停住时测试也停着，量不出来。
  let [longest, last] = [0, performance.now()];
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 10);
  let isDone = false;
  const uploading = me.tryUpload(work.id, slow, '剧本.docx').then((sent) => {
    isDone = true;
    return sent;
  });
  while (!isDone) {
    expect((await me.send('GET', '/api/health')).statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  clearInterval(timer);
  expect(longest).toBeLessThan(500);
  // 里面没有文字；机器很忙时也可能超过时间。
  expect((await uploading).json().message).toMatch(/里面没有文字|格式太复杂/);
});

test('同时上传太多时，多出来的马上说明现在太忙；断开的不再占着位置，之后照常导入', async () => {
  const work = await me.newWork();
  const address = await studio.app.listen({ host: '127.0.0.1', port: 0 });
  const slow = docxOf(documentXml('<w:t/>'.repeat(900_000)));
  const leaving = new AbortController();
  const upload = (bytes: Buffer, signal?: AbortSignal) =>
    fetch(
      `${address}/api/works/${work.id}/scripts/file?${new URLSearchParams({
        requestId: crypto.randomUUID(),
        fileName: '剧本.docx',
      })}`,
      {
        method: 'POST',
        body: new Uint8Array(bytes),
        headers: {
          'content-type': 'application/octet-stream',
          origin: address,
          cookie: [...me.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        },
        ...(signal ? { signal } : {}),
      },
    );
  // 先看读一份要多久，机器忙的时候会慢几倍。
  const alone = performance.now();
  await upload(slow);
  const oneMs = performance.now() - alone;
  // 一起发来，比读的和排队的位置多几份。
  const waiting = Array.from({ length: 2 + QUEUE_MAX + 5 }, () =>
    upload(slow, leaving.signal).catch(() => null),
  );
  const refused = await Promise.any(
    waiting.map(async (sending) => {
      const sent = await sending;
      if (sent?.status !== 429) throw new Error('没有被拒绝');
      return sent.json();
    }),
  );
  expect(refused).toMatchObject({ error: 'busy', message: expect.stringContaining('过一会儿') });
  leaving.abort();
  await Promise.all(waiting);
  // 都断开了，不用等它们一份份读完：排着的有 QUEUE_MAX 份，一次读两份。
  const started = performance.now();
  await expect
    .poll(async () => (await upload(makeDocx('雨。'))).status, { timeout: 10_000 })
    .toBe(201);
  expect(performance.now() - started).toBeLessThan(1000 + (oneMs * QUEUE_MAX) / 4);
});

test('还没开始读就断开的，不会再去读，也不占位置', async () => {
  const work = await me.newWork();
  const path = () =>
    `/api/works/${work.id}/scripts/file?${new URLSearchParams({
      requestId: crypto.randomUUID(),
      fileName: '剧本.docx',
    })}`;
  if (!studio.app.server.listening) await studio.app.listen({ host: '127.0.0.1', port: 0 });
  // 一份要读一秒左右。都还占着位置的话，读的和排队的正好满了。
  await leaveWhileReading(studio, {
    table: 'works',
    count: 2 + QUEUE_MAX + 4,
    path,
    cookies: me.cookies,
    body: docxOf(documentXml('<w:t/>'.repeat(900_000))),
  });
  const next = await me.send('POST', path(), {
    body: makeDocx('雨。'),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(next.statusCode, next.body).toBe(201);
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

test('更新之前就打开着的页面点“开始拆”，提示刷新，没有提交', async () => {
  const work = await me.newWork();
  const { episodes } = await me.paste(work.id, SCRIPTS.多集 ?? '');
  const [one = ''] = episodes.map((episode) => episode.id);
  const { scriptEpisodes: _, ...rest } = await me.draftSubmission(work.id, [one]);
  const response = await me.send('POST', `/api/works/${work.id}/breakdowns`, {
    body: { ...rest, scriptEpisodeIds: [one] },
  });
  expect(response.statusCode).toBe(400);
  expect(response.json().message).toContain('请刷新页面再试');
  expect((await me.readEpisode(one)).jobs).toEqual([]);
});

test('在别处又拆过一次的不提交：没有刷新的页面，和晚到的那一份', async () => {
  const work = await me.newWork();
  const { episodes } = await me.paste(work.id, SCRIPTS.多集 ?? '');
  const [one = '', two = ''] = episodes.map((episode) => episode.id);
  const send = async (body: object) => {
    const response = await me.send('POST', `/api/works/${work.id}/breakdowns`, { body });
    return [response.statusCode, response.json().error];
  };
  const count = async () => (await me.readEpisode(one)).jobs.length;
  const refused = [409, 'quote_changed'];

  // 两个窗口都还没有拆过，同时点：只拆一次。
  const [first, second] = await Promise.all([
    me.draftSubmission(work.id, [one]),
    me.draftSubmission(work.id, [one]),
  ]);
  const both = await Promise.all([send(first), send(second)]);
  expect(both.map(([code]) => code).sort()).toEqual([201, 409]);
  await runBreakdowns(studio);
  // 拆完之后，没有刷新的窗口再点，或者那一份晚到，都不会再拆；和别的集一起提交也一样。
  const late = await me.draftSubmission(work.id, [one]);
  const stale = { ...first, requestId: crypto.randomUUID() };
  expect(await send(stale)).toEqual(refused);
  const together = await me.draftSubmission(work.id, [one, two]);
  const [, other] = together.scriptEpisodes;
  expect(await send({ ...together, scriptEpisodes: [...first.scriptEpisodes, other] })).toEqual(
    refused,
  );
  expect((await me.readEpisode(two)).jobs).toEqual([]);
  expect(await count()).toBe(1);

  // 看过最新的，正常重新拆；没有拆成的也算一次，再试不受影响。
  await me.submit(work.id, [one]);
  await studio.db
    .updateTable('jobs')
    .set({ status: 'failed', cost_state: 'released', cost_cents: 0, problem: '测试' })
    .where('script_episode_id', '=', one)
    .where('status', '=', 'queued')
    .execute();
  expect(await send(late)).toEqual(refused);
  await me.submit(work.id, [one]);
  await runBreakdowns(studio);
  expect(await count()).toBe(3);
});

test('模型变了、集不属于这部作品时，不提交', async () => {
  const [one, other] = [await me.newWork(), await me.newWork()];
  const { episodes } = await me.paste(one.id, '雨。');
  const ids = episodes.map((episode) => episode.id);
  const changed = await me.send('POST', `/api/works/${one.id}/breakdowns`, {
    body: { ...(await me.draftSubmission(one.id, ids)), fingerprint: '0'.repeat(64) },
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
    { id: ids[0], order: 1, title: '离家', state: 'new', episodeId: null, isCurrent: false },
    { id: ids[1], order: 2, title: '进城', state: 'new', episodeId: null, isCurrent: false },
    { id: ids[2], order: 3, title: '重逢', state: 'new', episodeId: null, isCurrent: false },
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

test('一次提交的修改太多，不接受', async () => {
  const { draft } = await draftOf();
  const many = Array.from({ length: 200 }, () => ({ type: 'edit_title' as const, title: '改' }));
  const response = await me.tryEdit(draft, ...many);
  expect([response.statusCode, response.json().message]).toEqual([
    400,
    expect.stringContaining('请分几次保存'),
  ]);
  expect((await me.readBreakdown(draft.id)).version).toBe(1);
});

/** 绕过接口直接写进一版坏的内容，再写一版好的作为现在这一版。 */
async function withDamagedVersion(draft: Breakdown) {
  const [scene, ...scenes] = draft.content.scenes;
  const damaged = { ...draft.content, scenes: [scene, scene, ...scenes] };
  for (const [index, content] of [damaged, draft.content].entries()) {
    const { work_id, created_by } = await studio.db
      .selectFrom('breakdown_versions')
      .select(['work_id', 'created_by'])
      .where('breakdown_id', '=', draft.id)
      .where('version', '=', 1)
      .executeTakeFirstOrThrow();
    await studio.db
      .insertInto('breakdown_versions')
      .values({
        breakdown_id: draft.id,
        work_id,
        created_by,
        version: index + 2,
        save_id: crypto.randomUUID(),
        label: '',
        content: JSON.stringify(content),
      })
      .execute();
  }
  const setVersion = (version: number) =>
    studio.db.updateTable('breakdowns').set({ version }).where('id', '=', draft.id).execute();
  await setVersion(3);
  return { damaged: 2, setVersion };
}

test('内容不完整的一版，不能退回，也不能确认', async () => {
  const { work, draft } = await draftOf();
  const { damaged, setVersion } = await withDamagedVersion(draft);
  const reverted = await me.tryRevert({ ...draft, version: 3 }, damaged);
  expect([reverted.statusCode, reverted.json().message]).toEqual([
    400,
    expect.stringContaining('编号重复'),
  ]);
  await setVersion(damaged);
  const confirmed = await me.tryConfirm({ ...draft, version: damaged });
  expect([confirmed.statusCode, confirmed.json().message]).toEqual([
    400,
    expect.stringContaining('编号重复'),
  ]);
  const { rows } = await studio.pool.query('select from episodes where work_id = $1', [work.id]);
  expect(rows).toHaveLength(0);
});

// ---- 数据库的保护 ----

test('原文、回答、每一版和出处不能改，拆分稿的固定内容也不能，不管用什么办法', async () => {
  const { draft } = await draftOf();
  await me.confirm(await me.settle(draft));
  const refused = async (statement: string) => {
    await expect([statement, studio.pool.query(statement)][1], statement).rejects.toMatchObject({
      code: '23001',
    });
  };
  for (const statement of [
    `update scripts set content = '改过'`,
    `update script_episodes set paragraphs = '["改过"]'`,
    `update job_answers set raw = '改过'`,
    `update job_answers set usage = null`,
    `update breakdown_versions set content = '{}'`,
    `update shot_sources set paragraphs = '{1}'`,
    `update shot_sources set breakdown_id = breakdown_id`,
    `update breakdowns set problems = '["改过"]'`,
    `update breakdowns set script_episode_id = script_episode_id`,
    `update breakdowns set job_id = job_id`,
    'delete from scripts',
    'delete from script_episodes',
    'delete from job_answers',
    'delete from breakdown_versions',
    'delete from breakdowns',
    'truncate scripts cascade',
    'truncate script_episodes cascade',
    'truncate job_answers',
    'truncate breakdown_versions cascade',
  ]) {
    await refused(statement);
  }
  // 当前版本必须存在。
  await expect(
    studio.pool.query('update breakdowns set version = 99 where id = $1', [draft.id]),
  ).rejects.toMatchObject({ code: '23503' });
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
      const { paragraphs, content, issues } = await me.latest(id);
      expect(paragraphs).toEqual(expected[index]?.paragraphs);
      expect(issues.filter((issue) => issue.code === 'uncovered')).toEqual([]);
      const source = readSource(paragraphs);
      expectSound(source, content, id);
      const episode = await me.confirm(await me.settle(await me.latest(id)));
      expect(episode.order).toBe(index + 1);
      expect(episode.scenes.length).toBe(content.scenes.length);

      expect((await linesIn(episode.id)).map(({ words }) => words)).toEqual(
        linesOf(content).map((line) => lineText(source, line)),
      );
    }
  },
);

test.each(Object.entries(MARKED_SCRIPTS))(
  '%s：模型完全答对，确认之后每句台词都记在说话的人名下',
  async (_name, script) => {
    const work = await me.newWork();
    const { episodes } = await me.paste(work.id, script.lines.map(({ t }) => t).join('\n'));
    const [id = ''] = episodes.map((episode) => episode.id);
    await me.submit(work.id, [id]);
    const value = correctAnswer(script);
    const answered = createSimulatedTextModel({ delayMs: 0 });
    await runBreakdowns(studio, {
      ...answered,
      generateJson: async (request) => ({
        ...(await answered.generateJson(request)),
        value,
        raw: JSON.stringify(value),
      }),
    });
    const draft = await me.latest(id);
    expect(draft.problems).toEqual([]);
    const aliases = draft.content.characters.flatMap((one) =>
      one.aliases.map((alias) => ({
        type: 'add_alias' as const,
        characterId: one.id,
        alias: alias.name,
      })),
    );
    const settled = aliases.length > 0 ? await me.edit(draft, ...aliases) : draft;
    const saved = await linesIn((await me.confirm(settled)).id);
    // 一句分给几个镜头的，接起来再比。
    const join = (lines: { speaker: string | null; words: string }[]) =>
      lines
        .map(
          ({ speaker, words }, index) =>
            (lines[index - 1]?.speaker === speaker ? '' : `\n${speaker}：`) +
            words.replace(/\s/g, ''),
        )
        .join('');
    expect(join(saved)).toBe(join(script.lines.flatMap(saidIn)));
  },
);

/** 正式的台词，按先后。 */
const linesIn = (episodeId: string) =>
  studio.db
    .selectFrom('lines')
    .innerJoin('shots', 'shots.id', 'lines.shot_id')
    .innerJoin('scenes', 'scenes.id', 'shots.scene_id')
    .leftJoin('characters', 'characters.id', 'lines.character_id')
    .select(['lines.text as words', 'characters.name as speaker'])
    .where('scenes.episode_id', '=', episodeId)
    .orderBy('scenes.position')
    .orderBy('shots.position')
    .orderBy('lines.position')
    .execute();
