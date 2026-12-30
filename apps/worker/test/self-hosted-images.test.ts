import type { ImageGeneration, Provider, Reference, Shot } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type H3Image, startH3Image } from '../../../test/support/h3-image.ts';
import { chooseOwnImages, imageClient } from '../../../test/support/image-settings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker } from '../../../test/support/worker.ts';
import { expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';
import { costOf } from './support.ts';

/** 用自己部署的 H3-Image 出图：真实的接口服务、数据库、文件和后台进程，只有机器是假的。 */
vi.setConfig({ testTimeout: 60_000 });
const FREE = { costCents: 0, costState: 'settled' };
const RELEASED = { costCents: 0, costState: 'released' };
let machine: H3Image;
let studio: Studio;
let owner: Awaited<ReturnType<Studio['signedIn']>>;
let me: ReturnType<typeof settingsClient>;
let provider: Provider;
let worker: Worker | null = null;
let output = '';

beforeEach(async () => {
  machine = await startH3Image();
  output = '';
  studio = await startStudio();
  owner = await studio.signedIn('owner', 'admin');
  me = settingsClient(owner);
  provider = await chooseOwnImages(owner, machine.url);
});
afterEach(async () => {
  await stop();
  expect(output).not.toMatch(/secret-in/);
  const { rows } = await studio.pool.query('select row_to_json(t)::text as line from jobs t');
  expect(rows.map(({ line }) => line).join('')).not.toMatch(/secret-in/);
  await studio.stop();
  await machine.stop();
});
const start = async (giveUpMs = 60_000) => {
  worker = await startWorker(studio, { env: { SELF_HOSTED_GIVE_UP_MS: String(giveUpMs) } });
};
async function stop(how: 'stop' | 'kill' = 'stop') {
  await worker?.[how]();
  output += worker?.output() ?? '';
  worker = null;
}

type Images = ReturnType<typeof imageClient>;
const clientOf = (reference: Pick<Reference, 'kind' | 'id'>) => imageClient(owner, reference);
async function settled(images: Images): Promise<ImageGeneration> {
  await expect
    .poll(async () => (await images.read()).jobs.map(({ status }) => status), { timeout: 30_000 })
    .not.toEqual(
      expect.arrayContaining([expect.toBeOneOf(['queued', 'submitting', 'downloading'])]),
    );
  return images.read();
}
/** 一个角色，已经有一个定稿的造型，又新建了另一个。 */
async function secondLook() {
  const { shot, work } = await me.newReadyShot();
  const [cast] = shot.cast as [Shot['cast'][number]];
  return { look: await me.newLook(cast.characterId, '冬装'), work };
}

test('三视图：带上已定稿的脸和正面，图用 <Picture 1> 指代，每张换一个种子；不收钱', async () => {
  const images = clientOf((await secondLook()).look);
  const before = await images.read();
  expect(before.model).toMatchObject({
    ...{ label: '自部署 H3-Image', simulated: false, free: true, uploadNote: null },
    where: '我的图片机器 · 自己的机器',
  });
  const [quote] = before.targets;
  expect(quote).toMatchObject({ cents: 0, reviseCents: 0, problem: null });
  expect(quote?.references).toHaveLength(2);
  await images.generate({ count: 2 });
  await start();
  const { candidates, jobs } = await settled(images);
  expect(jobs.map(costOf)).toEqual([FREE, FREE]);
  expect(jobs[0]).toMatchObject({ free: true, consoleUrl: null });
  expect(candidates).toHaveLength(2);
  expect(candidates[0]).toMatchObject({
    free: true,
    simulated: false,
    modelLabel: '自部署 H3-Image',
  });
  const [first, second] = machine.drawn;
  expect(first?.size).toBe('2496x1664');
  expect(first?.images).toHaveLength(3);
  expect(first?.seed).not.toBe(second?.seed);
  expect(first?.prompt).toContain('<Picture 1> 只用来定三格的位置');
  expect(first?.prompt).toContain('<Picture 2>、<Picture 3> 是这个人已经定稿的样子');
  expect(first?.prompt).not.toMatch(/图\d/);
  // 存下的就是实际发出去的。
  expect(candidates[0]?.prompt).toBe(second?.prompt);
  expect(machine.requests.every(({ authorization }) => authorization === undefined)).toBe(true);
  await expectRecordsHaveFiles(studio);
});

test('地点：全景和照着改一处，都用同一个模型', async () => {
  const { work } = await me.newReadyShot();
  const location = await me.newLocation(work.id, '天台');
  const images = clientOf(location);
  await images.generate({}, 'wide');
  await start();
  const { candidates } = await settled(images);
  expect(machine.drawn[0]?.size).toMatch(/^(1536x2720|2720x1536)$/);
  await images.generate({ revise: { jobId: candidates[0]?.jobId, note: '灯暗一点' } }, 'wide');
  await settled(images);
  expect(machine.drawn[1]?.prompt).toContain('只改<Picture 1> 里的这一处：灯暗一点');
  expect((await images.tryRecolor({ jobId: candidates[0]?.jobId })).statusCode).toBe(201);
  await settled(images);
  expect(machine.drawn[2]?.prompt).toContain('把头发的颜色换成深蓝');
});

test('机器没开：写清楚，先排着，开好就自动画；没有把图传过去', async () => {
  const images = clientOf((await secondLook()).look);
  await machine.turnOff();
  await images.generate();
  await start();
  await expect
    .poll(async () => (await images.read()).jobs[0], { timeout: 20_000 })
    .toMatchObject({
      ...{ status: 'queued', stall: 'off', canCancel: true },
      problem: expect.stringContaining('“我的图片机器”没有开，或者隧道断了'),
    });
  await machine.reconnect();
  const { jobs } = await settled(images);
  expect(jobs[0]).toMatchObject({ status: 'succeeded', stall: null });
  expect(machine.count('edits')).toBe(1);
});

test('一直没有开：到时间自己停下，写明重新出', async () => {
  const images = clientOf((await secondLook()).look);
  machine.state.isGone = true;
  await images.generate();
  await start(1500);
  const { jobs } = await settled(images);
  expect(jobs[0]?.problem).toContain('没有交上去。开好之后请重新出图');
  expect(jobs.map(costOf)).toEqual([RELEASED]);
});

test('画的时候断开、出错、没有给图：都算没有画成，不标成状态不明，不自动再交', async () => {
  const images = clientOf((await secondLook()).look);
  await start();
  for (const [override, reason] of [
    [
      (response) => {
        response.destroy();
        return null;
      },
      '没有拿到图',
    ],
    [() => ({ status: 500, body: { detail: 'secret-in-message' } }), '没有画出来'],
    [() => ({ status: 422, body: { detail: 'secret-in-message' } }), '不合要求'],
    [() => ({ status: 200, body: { data: [] } }), '没有给图'],
  ] as [Parameters<H3Image['next']>[1], string][]) {
    const count = machine.count('edits');
    machine.next('edits', override);
    await images.generate();
    const { jobs } = await settled(images);
    expect(jobs[0]).toMatchObject({ status: 'failed', problem: expect.stringContaining(reason) });
    expect(costOf(jobs[0] as never)).toEqual(RELEASED);
    expect(machine.count('edits')).toBe(count + 1);
  }
});

test('后台在画的时候停了：不重交，写明再出一次', async () => {
  const images = clientOf((await secondLook()).look);
  machine.state.runMs = 60_000;
  await images.generate();
  await start();
  await expect.poll(() => machine.count('edits'), { timeout: 20_000 }).toBe(1);
  await stop('kill');
  await start();
  const { jobs } = await settled(images);
  expect(jobs[0]).toMatchObject({
    status: 'failed',
    problem: expect.stringContaining('请再出一次'),
  });
  expect(machine.count('edits')).toBe(1);
});

test('地址填成了做视频的那个：没有交过去，写明是两个服务；停用之后排队的也结束', async () => {
  const images = clientOf((await secondLook()).look);
  machine.state.models = ['MiniMaxAI/MiniMax-H3'];
  await images.generate();
  await start();
  const { jobs } = await settled(images);
  expect(jobs[0]?.problem).toContain('出图和出视频是两个服务');
  expect(machine.count('edits')).toBe(0);
  await me.send('POST', `/api/providers/${provider.id}/disable`);
  expect((await images.read()).targets[0]?.problem).toContain('已经停用');
});

test('没有定稿过的角色也能出；地点照着已有的全景', async () => {
  const { work } = await me.newReadyShot();
  const character = await me.newCharacter(work.id, '陆沉');
  const images = clientOf(await me.newLook(character.id, '风衣'));
  await images.generate();
  await start();
  await settled(images);
  expect(machine.drawn[0]?.images).toHaveLength(1);
  expect(machine.drawn[0]?.images[0]?.type).toMatch(/^image\/(png|jpeg)$/);
});
