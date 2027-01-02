import { afterAll, beforeAll, expect, test } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { AGENT_ROUTES, APPROVAL_ROUTES, callAs, UNDO_ROUTES } from '../src/agent/gate.ts';
import { TOOLS } from '../src/agent/tools/index.ts';

let studio: Studio;
let owner: Awaited<ReturnType<Studio['signedIn']>>;
beforeAll(async () => {
  studio = await startStudio();
  owner = await studio.signedIn('owner', 'admin');
});
afterAll(() => studio.stop());

/** 直接用 agent 的身份调用接口，绕过工具。 */
const asAgent = (method: string, url: string, body?: object) =>
  callAs(
    {
      kind: 'agent',
      user: { id: owner.account.id, username: 'owner', role: 'admin' },
      activityId: crypto.randomUUID(),
      client: 'claude-code',
    },
    () =>
      studio.app.agentApp.inject({
        method: method as 'GET',
        url: url.replaceAll(/:\w+/g, crypto.randomUUID()),
        ...(body ? { payload: body } : {}),
      }),
  );

test('名单就是这些，多一条都要在这里写明', () => {
  expect([...AGENT_ROUTES.keys()].sort()).toEqual(
    [
      'GET /api/home',
      'GET /api/works',
      'POST /api/works',
      'GET /api/works/:id',
      'PATCH /api/works/:id',
      'GET /api/works/:id/summary',
      'GET /api/works/archived',
      'POST /api/works/archive',
      'POST /api/works/restore',
      'GET /api/works/:id/scripts',
      'POST /api/works/:id/scripts',
      'GET /api/script-episodes/:id',
      'POST /api/script-episodes/:id/agent-breakdowns',
      'GET /api/breakdowns/:id',
      'PATCH /api/breakdowns/:id',
      'POST /api/breakdowns/:id/confirm',
      'GET /api/voices',
      'GET /api/works/:id/settings',
      'POST /api/works/:id/characters',
      'GET /api/characters/:id',
      'PATCH /api/characters/:id',
      'POST /api/characters/:id/looks',
      'GET /api/looks/:id',
      'PATCH /api/looks/:id',
      'POST /api/works/:id/locations',
      'GET /api/locations/:id',
      'PATCH /api/locations/:id',
      'GET /api/looks/:id/image-generation',
      'GET /api/locations/:id/image-generation',
      'POST /api/looks/:id/generated-images',
      'POST /api/locations/:id/generated-images',
      'POST /api/looks/:id/chosen-images',
      'POST /api/locations/:id/chosen-images',
      'POST /api/looks/:id/approvals',
      'POST /api/locations/:id/approvals',
      'GET /api/looks/:id/contact-sheet',
      'GET /api/locations/:id/contact-sheet',
      'POST /api/works/:id/episodes',
      'GET /api/episodes/:id',
      'PATCH /api/episodes/:id',
      'GET /api/episodes/:id/progress',
      'POST /api/episodes/:id/scenes',
      'PATCH /api/scenes/:id',
      'POST /api/scenes/:id/move',
      'POST /api/scenes/:id/shots',
      'GET /api/shots/:id',
      'PATCH /api/shots/:id',
      'POST /api/shots/:id/move',
      'GET /api/shots/:id/jobs',
      'GET /api/shots/:id/contact-sheet',
      'PATCH /api/segments/:id',
      'GET /api/segments/:id/preview',
      'GET /api/segments/:id/previz',
      'POST /api/segments/:id/previz',
      'POST /api/segments/:id/previz/choice',
      'POST /api/segments/:id/previz/seen',
      'GET /api/previzes/:id/contact-sheet',
      'POST /api/segments/regroup/preview',
      'POST /api/segments/regroup',
      'POST /api/batches/quote',
      'POST /api/batches',
      'GET /api/characters/:id/reference-voice',
      'POST /api/sounds/quote',
      'POST /api/sounds',
      'GET /api/batches/:id',
      'POST /api/batches/:id/cancel',
      'GET /api/works/:id/jobs',
      'GET /api/jobs/:id',
      'POST /api/jobs/:id/cancel',
      'POST /api/approvals',
      'GET /api/approvals',
      'GET /api/approvals/:id',
      'POST /api/approvals/:id/withdraw',
      'GET /api/works/:id/held-jobs',
      'GET /api/works/:id/allowance',
      'POST /api/segments/:id/selection',
      'POST /api/lines/:id/selection',
      'POST /api/jobs/:id/accept-changes',
      'GET /api/episodes/:id/final',
      'PATCH /api/episodes/:id/final-cut',
      'POST /api/shots/:id/videos',
      'POST /api/works/:id/musics',
      'GET /api/works/:id/music',
      'POST /api/works/:id/music/pieces',
      'POST /api/works/:id/music/choices',
      'POST /api/musics/:id/parts',
      'GET /api/episodes/:id/song-cut',
      'POST /api/episodes/:id/song-cut',
      'POST /api/episodes/:id/song',
      'GET /api/episodes/:id/exports',
      'POST /api/episodes/:id/exports',
    ].sort(),
  );
});

test('没有列出来的接口，一条都不能用；列出来的都真的有', async () => {
  const { registeredRoutes } = studio.app.agentApp;
  expect(registeredRoutes.size).toBeGreaterThan(80);
  const denied = [...registeredRoutes].filter((route) => !AGENT_ROUTES.has(route));
  for (const route of denied) {
    const [method = '', url = ''] = route.split(' ');
    const response = await asAgent(method, url, method === 'GET' ? undefined : {});
    expect([route, response.statusCode]).toEqual([route, 403]);
  }
  for (const route of [...AGENT_ROUTES.keys(), ...UNDO_ROUTES.keys(), ...APPROVAL_ROUTES.keys()]) {
    expect(registeredRoutes).toContain(route);
  }
});

test('密钥、供应商、预算、成员、花钱和状态不明的处理都拿不到', async () => {
  for (const [method, url] of [
    ['GET', '/api/providers'],
    ['POST', '/api/providers'],
    ['PATCH', '/api/providers/:id'],
    ['DELETE', '/api/providers/:id'],
    ['GET', '/api/members'],
    ['POST', '/api/members'],
    ['PATCH', '/api/video-default'],
    ['GET', '/api/session'],
    ['POST', '/api/works/:id/breakdowns'],
    ['POST', '/api/segments/:id/videos'],
    ['POST', '/api/shots/:id/speech'],
    ['POST', '/api/episodes/:id/batches'],
    ['POST', '/api/jobs/:id/resolve'],
    ['POST', '/api/jobs/:id/resume'],
    ['POST', '/api/jobs/:id/stop-waiting'],
    ['DELETE', '/api/shots/:id'],
    ['DELETE', '/api/episodes/:id'],
    ['DELETE', '/api/characters/:id'],
    // 上传、删除音乐，取消、删掉和下载导出的，都由主人自己做。
    ['DELETE', '/api/musics/:id'],
    ['POST', '/api/exports/:id/cancel'],
    ['DELETE', '/api/exports/:id'],
    ['GET', '/api/exports/:id/download'],
    ['POST', '/api/works/:id/held-jobs/confirm'],
    // 批准只能由主人在网页上点。
    ['POST', '/api/approvals/:id/approve'],
    ['POST', '/api/approvals/:id/decline'],
    // 额度也是：它不能给自己加。
    ['POST', '/api/works/:id/allowance'],
    ['DELETE', '/api/works/:id/allowance'],
    ['GET', '/api/allowances'],
    ['GET', '/api/agent/unfinished'],
    ['POST', '/api/agent/unfinished/cancel'],
    // 主人在网页上用的，也不能自己放开自己、自己改回去。
    ['GET', '/api/agent'],
    ['POST', '/api/agent/stop'],
    ['POST', '/api/agent/resume'],
    ['POST', '/api/agent/activities/:id/undo'],
  ] as const) {
    const response = await asAgent(method, url, method === 'GET' ? undefined : {});
    expect([url, response.statusCode]).toEqual([url, expect.toBeOneOf([403, 404])]);
  }
});

test('没有写明是谁的请求，列出来的也不能用；请求里写自己是谁没有用', async () => {
  const response = await studio.app.agentApp.inject({
    method: 'GET',
    url: '/api/works',
    headers: { 'x-user': 'owner', cookie: 'studio=anything' },
  });
  expect(response.statusCode).toBe(403);
});

test('agent 不能设预算，也不能换成真的视频模型，直接调用接口也不行', async () => {
  const work = {
    requestId: crypto.randomUUID(),
    name: '雨夜站台',
    aspectRatio: '9:16',
    styleType: 'anime',
    styleDescription: '',
  };
  for (const extra of [
    { budgetLimitCents: 100 },
    { budgetLimitCents: null },
    { fillsSound: true },
    { videoModel: 'sand-ai:magi-2' },
    { videoModel: '不认识的' },
  ]) {
    const response = await asAgent('POST', '/api/works', { ...work, ...extra });
    expect([extra, response.statusCode]).toEqual([extra, 403]);
  }
  expect((await asAgent('POST', '/api/works', work)).statusCode).toBe(201);
});

test('“AI 生成”的标识，agent 只能打开，直接调用接口也关不掉', async () => {
  const url = '/api/episodes/:id/final-cut';
  const body = { version: 1, saveId: crypto.randomUUID() };
  const off = await asAgent('PATCH', url, { ...body, labeled: false });
  expect([off.statusCode, off.json().message]).toEqual([
    403,
    expect.stringContaining('只能由主人'),
  ]);
  // 打开的过得了这一关，没有这一集才不行。
  expect((await asAgent('PATCH', url, { ...body, labeled: true })).statusCode).toBe(404);
});

test('只有连上来的 agent 能直接交拆好的结果，网页不能', async () => {
  const url = `/api/script-episodes/${crypto.randomUUID()}/agent-breakdowns`;
  const response = await owner.send('POST', url, { body: {} });
  expect(response.statusCode).toBe(403);
});

test('工具如实写明会不会改东西；要拍板的都要主人的原话', async () => {
  const agent = await connectAgent(studio);
  const needsQuote = TOOLS.filter((tool) => tool.kind === 'write' && tool.needsQuote);
  expect(needsQuote.map(({ name }) => name)).toEqual([
    'confirm_breakdown',
    'approve_reference',
    'choose_candidate',
    'import_videos',
    'make_music',
    'export_final',
  ]);
  for (const owner_words of [undefined, '', '   ']) {
    const said = await agent.tryUse('confirm_breakdown', {
      breakdownId: crypto.randomUUID(),
      version: 1,
      ...(owner_words === undefined ? {} : { owner_words }),
    });
    expect(said.isError).toBe(true);
    expect(said.text).toContain('owner_words');
  }
  await agent.leave();
});
