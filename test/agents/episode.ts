import assert from 'node:assert/strict';
import type { AgentOverview, EpisodeExports, ShotJobs, Work } from '@green-fruit/shared';
import type { browserOf } from '../support/gfs.ts';
import type { openClient } from './clients.ts';
import type { Turn } from './fake-model.ts';

const SCRIPT = ['1-1 站台 夜 外', '阿栀抱着伞，看向空荡荡的铁轨。', '阿栀：末班车，还有七分钟。'];
const shotAt = (paragraph: number, quote: string[]) => ({
  paragraphs: [paragraph],
  size: 'medium',
  camera: 'static',
  action: '阿栀抱着伞，看向铁轨',
  cast: ['阿栀'],
  lines: quote.map((words) => ({
    paragraph,
    quote: words,
    speaker: '阿栀',
    tone: '',
    offscreen: false,
  })),
});
const breakdownOf = (quote: string) => ({
  characters: [{ name: '阿栀', aliases: [] }],
  props: [],
  scenes: [
    {
      location: '站台',
      time: '夜',
      setting: 'exterior',
      shots: [shotAt(2, []), shotAt(3, [quote])],
    },
  ],
  withoutShot: [{ paragraph: 1, why: 'heading' }],
  notDialogue: [],
});

/**
 * 一位主人和 agent 从一段剧本做到导出成片，全部用模拟的，不花钱。装好的包的检查（packaging/check）也走这一遍，
 * 那里没有 Vitest，所以用 node:assert。
 */
export async function makeEpisode(
  client: Awaited<ReturnType<typeof openClient>>,
  owner: ReturnType<typeof browserOf>,
  onFirstTurn: (turn: Turn) => void = () => {},
) {
  const ids = {
    ...{ work: '', scriptEpisode: '', breakdown: '', look: '', location: '' },
    ...{ episode: '', shot: '' },
  };

  const first = await client.say('启动漫剧 studio，把这一集拆成镜头', async (turn) => {
    assert.match(turn.request, /green-fruit:green-fruit-studio/);
    onFirstTurn(turn);
    const { skill, reference } = await client.readSkill(turn);
    assert.match(skill, /你动手，主人拍板，程序把关/);
    assert.match(reference, /拆得好的一集/);

    const started = await turn.use('start_studio');
    assert.match(started.text, /http:\/\/127\.0\.0\.1:\d+/);
    // 主人用 SSH 登录在用的，要看得到怎样转发。
    assert.match(started.text, /ssh -N -L/);
    await turn.use('studio_status');
    const work = await turn.use('save_work', {
      name: '雨夜站台',
      aspectRatio: '9:16',
      styleType: 'anime',
      owner_words: '把这一集拆成镜头',
    });
    ids.work = work.data.workId;
    const added = await turn.use('add_script', { workId: ids.work, text: SCRIPT.join('\n') });
    ids.scriptEpisode = added.data.episodes[0].scriptEpisodeId;
    assert.match((await turn.use('read_script', { rules: true })).text, /withoutShot/);
    const target = { scriptEpisodeId: ids.scriptEpisode };
    const script = await turn.use('read_script', target);
    assert.deepEqual(script.data.paragraphs[2], { n: 3, text: SCRIPT[2] });
    // 抄错一个字，退回来，什么都没有保存。
    const wrong = await turn.use('submit_breakdown', {
      ...target,
      ...breakdownOf('末班车，还有八分钟。'),
    });
    assert.equal(wrong.data?.breakdownId, undefined);
    const draft = await turn.use('submit_breakdown', {
      ...target,
      ...breakdownOf('末班车，还有七分钟。'),
    });
    ids.breakdown = draft.data.breakdownId;
    await turn.use('show_owner', {
      target: { page: 'script', workId: ids.work, scriptEpisodeId: ids.scriptEpisode },
      message: '拆好了，请看一下',
    });
    return '拆成了 2 个镜头，可以确认吗？';
  });
  assert.match(first, /可以确认吗/);

  // 没有预算时，模拟的也不能生成，由主人在网页上填。
  await owner.signIn();
  const { version } = (await owner.send('GET', `/api/works/${ids.work}`)).json<Work>();
  const budget = await owner.send('PATCH', `/api/works/${ids.work}`, {
    body: { version, saveId: crypto.randomUUID(), budgetLimitCents: 10_000 },
  });
  assert.equal(budget.statusCode, 200);

  // 下一句话是新的一个进程，studio 一直开着。
  await client.say('可以，确认吧', async ({ use }) => {
    const { data } = await use('read_breakdown', { breakdownId: ids.breakdown });
    const done = await use('confirm_breakdown', {
      breakdownId: ids.breakdown,
      version: data.version,
      owner_words: '可以，确认吧',
    });
    ids.location = done.data.newLocations[0].locationId;
    const { characterId, lookId } = done.data.newCharacters[0];
    ids.look = lookId;
    const [character, look, location] = [
      await use('read_settings', { characterId }),
      await use('read_settings', { lookId }),
      await use('read_settings', { locationId: ids.location }),
    ];
    await use('save_character', {
      characterId,
      version: character.data.version,
      appearance: '十八岁，黑色短发',
      voiceId: 'simulated:young-woman-calm',
      look: { lookId, version: look.data.version, description: '米色长大衣' },
    });
    await use('save_location', {
      locationId: ids.location,
      version: location.data.version,
      description: '露天站台，一盏昏黄的灯',
    });
    for (const target of [{ lookId }, { locationId: ids.location }]) {
      const { data: batch } = await use('generate', { images: [{ ...target, count: 1 }] });
      await use('check_jobs', { jobIds: batch.jobIds, waitSeconds: 40 });
      const seen = await use('view_candidates', target);
      // 图真的到了模型那里。
      assert.equal(seen.image?.subarray(0, 3).toString('hex'), 'ffd8ff');
      await use('use_image', { ...target, jobId: batch.jobIds[0], number: 1 });
    }
    ids.episode = done.data.episodeId;
    const episode = await use('read_episode', { episodeId: ids.episode });
    ids.shot = episode.data.items.findLast((one: { shotId?: string }) => one.shotId).shotId;
    return '角色和地点都写好了，可以定稿吗？';
  });

  let jobId = '';
  await client.say('可以定稿，接着做第二个镜头', async ({ use }) => {
    await use('approve_reference', {
      items: [{ lookId: ids.look }, { locationId: ids.location }],
      owner_words: '可以定稿',
    });
    const { data: before } = await use('read_shot', { shotId: ids.shot });
    // 先写一段白模：整份一次，再只改一个数，每次都看得到画面。
    const code = [
      "const a = person('阿栀', { at: [-1, 0] })",
      'a.walk([0, 2], [1, 0])',
      // 太短的镜头确认时合成了一段，几个镜头就写几个。
      'shots.forEach((_, index) => camera(index + 1, { look: a, height: 1.4 }))',
    ].join('\n');
    for (const input of [{ code }, { edits: [{ from: 'height: 1.4', to: 'height: 0.6' }] }]) {
      const drawn = await use('save_previz', { shotId: ids.shot, ...input });
      assert.equal(drawn.image?.subarray(0, 3).toString('hex'), 'ffd8ff');
    }
    const scope = { kind: 'segments', ids: [before.segment.segmentId] };
    for (const _ of ['配音', '视频']) {
      const quote = await use('quote', { scope });
      assert.equal(quote.data.real.jobs, 0);
      const { data } = await use('generate', { scope });
      const done = await use('check_jobs', { batchId: data.batchId, waitSeconds: 50 });
      assert.partialDeepStrictEqual(done.data, { succeeded: 1, failed: 0 });
    }
    const seen = await use('view_candidates', { shotId: ids.shot });
    assert.ok((seen.image?.byteLength ?? 0) > 1000);
    const shot = await use('read_shot', { shotId: ids.shot });
    jobId = shot.data.candidates[0].jobId;
    return '第一个很像，用它吗？';
  });

  const videos = [{ shotId: ids.shot, jobId, number: 1 }];
  await owner.send('POST', '/api/agent/stop');
  await client.say('就用第一个', async ({ use }) => {
    const stopped = await use('choose_candidate', { videos, owner_words: '就用第一个' });
    assert.match(stopped.text, /主人在网页上让你停下了/);
    return '你让我停下了，停在选用这一步。';
  });
  await owner.send('POST', '/api/agent/resume');
  await client.say('继续，就用第一个', async ({ use }) => {
    await use('choose_candidate', { videos, owner_words: '继续，就用第一个' });
    return '选好了';
  });

  const overview = (await owner.send('GET', `/api/agent?workId=${ids.work}`)).json<AgentOverview>();
  assert.partialDeepStrictEqual(overview.activities[0], {
    agent: client.label,
    status: 'done',
    quote: '继续，就用第一个',
  });
  const jobs = (await owner.send('GET', `/api/shots/${ids.shot}/jobs`)).json<ShotJobs>();
  assert.equal(jobs.selection?.jobId, jobId);
  assert.deepEqual(jobs.budget.spending.real, { reservedCents: 0, settledCents: 0 });

  // 画面是模拟的，要先告诉主人，他说照样导出才做。
  const target = { episodeId: ids.episode };
  await client.say('剪一下成片：开头慢慢亮起来，字幕大一点', async ({ use }) => {
    const seen = await use('read_final', target);
    assert.match(seen.text, /2 个镜头是模拟的画面/);
    await use('edit_final', {
      ...{ ...target, version: seen.data.version, fadesIn: true, captions: { size: 'large' } },
      owner_words: '开头慢慢亮起来，字幕大一点',
    });
    await use('show_owner', { target: { page: 'final', ...target }, message: '请从头放一遍' });
    return '改好了。两个镜头都是模拟的画面，要照样导出吗？';
  });
  await client.say('可以，就这样导出', async ({ use }) => {
    const { data } = await use('read_final', target);
    const input = { ...target, fingerprint: data.fingerprint, owner_words: '可以，就这样导出' };
    assert.match((await use('export_final', input)).text, /要先告诉主人/);
    await use('export_final', { ...input, withGaps: true });
    for (let count = 0; count < 5; count += 1) {
      const state = await use('read_final', { ...target, waitSeconds: 50 });
      if (state.data.exports[0].percent === undefined) break;
    }
    return '导出好了，请到成片页下载';
  });
  const { exports } = (
    await owner.send('GET', `/api/episodes/${ids.episode}/exports`)
  ).json<EpisodeExports>();
  assert.partialDeepStrictEqual(exports, [{ kind: 'video', status: 'succeeded', changes: [] }]);
  return { workId: ids.work, shotId: ids.shot, jobId };
}
