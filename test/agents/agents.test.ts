import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { AgentOverview, ShotJobs, Work } from '@green-fruit/shared';
import { describeTools } from '../../apps/api/src/agent/index.ts';
import type { Home } from '../../apps/cli/src/home.ts';
import { browserOf } from '../support/gfs.ts';
import { test as base } from '../support/home-test.ts';
import { type ClientName, openClient } from './clients.ts';
import type { Turn } from './fake-model.ts';

/*
 * 用真的 Claude Code 和 Codex，接假的模型，照给主人的说明装上插件，从一段剧本做到选用。假的模型只照写好的
 * 步骤调用工具，所以这里查的是插件装不装得上、说明读不读得到、工具和图片通不通，不是模型聪不聪明。
 */

const MAIN = resolve(import.meta.dirname, '../../apps/cli/src/main.ts');

interface Fixtures {
  open: (name: ClientName, home: Home) => ReturnType<typeof openClient>;
}
const test = base.extend<Fixtures>({
  // biome-ignore lint/correctness/noEmptyPattern: Vitest 要求第一个参数写成解构。
  open: async ({}, use) => {
    const opened: { root: string; stop: () => void }[] = [];
    await use(async (name, home) => {
      const root = await mkdtemp(join(tmpdir(), 'gf-agent-'));
      const client = await openClient(name, root, dirname(home.root));
      opened.push({ root, stop: client.stop });
      return client;
    });
    for (const { root, stop } of opened) {
      stop();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
});

/** 直接从仓库运行的，没有安装程序写的那个命令。 */
async function addCommand({ root }: Home) {
  const command = `#!/bin/sh\nGREEN_FRUIT_HOME='${root}' exec '${process.execPath}' '${MAIN}' "$@"\n`;
  await mkdir(join(root, 'bin'), { recursive: true });
  await writeFile(join(root, 'bin/gfs'), command, { mode: 0o700 });
}

/** 接 agent 之前的版本，没有 mcp 这个命令。 */
async function addOldCommand({ root }: Home) {
  await mkdir(join(root, 'bin'), { recursive: true });
  await mkdir(join(root, 'programs/current'), { recursive: true });
  await writeFile(join(root, 'bin/gfs'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
}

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

for (const name of ['claude', 'codex'] as const) {
  test.concurrent(`${name}：装上插件，读说明，从剧本做到选用；主人让它停下就停；不花钱`, async ({
    installedHome,
    open,
    expect,
  }) => {
    const home = await installedHome('.green-fruit');
    await addOldCommand(home);
    const client = await open(name, home);
    // 装着旧版时试过一次，更新之后新开对话就有全部工具，不会还记着旧的清单。
    await client.say('启动漫剧 studio', async (turn) => {
      expect((await turn.use('start_studio')).text).toContain('sh install.sh');
      return '要先更新';
    });
    await rm(join(home.root, 'programs'), { recursive: true });
    await addCommand(home);
    client.startOver();
    const owner = browserOf(home);
    const ids = { work: '', scriptEpisode: '', breakdown: '', look: '', location: '', shot: '' };

    const first = await client.say('启动漫剧 studio，把这一集拆成镜头', async (turn) => {
      expect(turn.request).toContain('green-fruit:green-fruit-studio');
      // Claude Code 先只写工具的名字，要用时再读说明；Codex 一开始就全部给出来。
      for (const { name: tool } of describeTools()) {
        expect(turn.request).toContain(
          client.vendor === 'openai' ? `"${tool}"` : `${client.toolPrefix}${tool}`,
        );
      }
      const { skill, reference } = await client.readSkill(turn);
      expect(skill).toContain('你动手，主人拍板，程序把关');
      expect(reference).toContain('拆得好的一集');

      const started = await turn.use('start_studio');
      expect(started.text).toMatch(/http:\/\/127\.0\.0\.1:\d+/);
      // 主人用 SSH 登录在用的，要看得到怎样转发。
      expect(started.text).toContain('ssh -N -L');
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
      expect((await turn.use('read_script', { rules: true })).text).toContain('withoutShot');
      const target = { scriptEpisodeId: ids.scriptEpisode };
      const script = await turn.use('read_script', target);
      expect(script.data.paragraphs[2]).toEqual({ n: 3, text: SCRIPT[2] });
      // 抄错一个字，退回来，什么都没有保存。
      const wrong = await turn.use('submit_breakdown', {
        ...target,
        ...breakdownOf('末班车，还有八分钟。'),
      });
      expect(wrong.data?.breakdownId).toBeUndefined();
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
    expect(first).toContain('可以确认吗');

    // 没有预算时，模拟的也不能生成，由主人在网页上填。
    await owner.signIn();
    const { version } = (await owner.send('GET', `/api/works/${ids.work}`)).json<Work>();
    const budget = await owner.send('PATCH', `/api/works/${ids.work}`, {
      body: { version, saveId: crypto.randomUUID(), budgetLimitCents: 10_000 },
    });
    expect(budget.statusCode).toBe(200);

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
        expect(seen.image?.subarray(0, 3).toString('hex')).toBe('ffd8ff');
        await use('use_image', { ...target, jobId: batch.jobIds[0], number: 1 });
      }
      const episode = await use('read_episode', { episodeId: done.data.episodeId });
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
      const scope = { kind: 'segments', ids: [before.segment.segmentId] };
      for (const _ of ['配音', '视频']) {
        const quote = await use('quote', { scope });
        expect(quote.data.real.jobs).toBe(0);
        const { data } = await use('generate', { scope });
        const done = await use('check_jobs', { batchId: data.batchId, waitSeconds: 50 });
        expect(done.data).toMatchObject({ succeeded: 1, failed: 0 });
      }
      const seen = await use('view_candidates', { shotId: ids.shot });
      expect(seen.image?.byteLength).toBeGreaterThan(1000);
      const shot = await use('read_shot', { shotId: ids.shot });
      jobId = shot.data.candidates[0].jobId;
      return '第一个很像，用它吗？';
    });

    const videos = [{ shotId: ids.shot, jobId, number: 1 }];
    await owner.send('POST', '/api/agent/stop');
    await client.say('就用第一个', async ({ use }) => {
      const stopped = await use('choose_candidate', { videos, owner_words: '就用第一个' });
      expect(stopped.text).toContain('主人在网页上让你停下了');
      return '你让我停下了，停在选用这一步。';
    });
    await owner.send('POST', '/api/agent/resume');
    await client.say('继续，就用第一个', async ({ use }) => {
      await use('choose_candidate', { videos, owner_words: '继续，就用第一个' });
      return '选好了';
    });

    const overview = (
      await owner.send('GET', `/api/agent?workId=${ids.work}`)
    ).json<AgentOverview>();
    expect(overview.activities[0]).toMatchObject({
      agent: client.label,
      status: 'done',
      quote: '继续，就用第一个',
    });
    const jobs = (await owner.send('GET', `/api/shots/${ids.shot}/jobs`)).json<ShotJobs>();
    expect(jobs.selection?.jobId).toBe(jobId);
    expect(jobs.budget.spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
  });

  test.concurrent(`${name}：没有装 studio、装的是旧版时，照样能对话，说得出怎么办`, async ({
    emptyHome,
    open,
    expect,
  }) => {
    const home = await emptyHome('.green-fruit');
    expect(existsSync(join(home.root, 'bin/gfs'))).toBe(false);
    const client = await open(name, home);
    const start = async (turn: Turn) => {
      const { text } = await turn.use('start_studio');
      return text;
    };
    const said = await client.say('启动漫剧 studio', async (turn) => {
      expect(await start(turn)).toContain('还没有装 studio');
      const { skill, trouble } = await client.readSkill(turn);
      expect(skill).toContain('references/trouble.md');
      expect(trouble).toContain('/docs/install.md');
      return '还没有装 studio';
    });
    expect(said).toContain('还没有装 studio');

    await addOldCommand(home);
    await client.say('再试一次', async (turn) => {
      expect(await start(turn)).toContain('sh install.sh');
      return '要先更新';
    });
  });
}
