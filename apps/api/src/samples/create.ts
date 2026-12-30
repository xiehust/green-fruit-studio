import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_VIDEO_MODEL_ID } from '@green-fruit/models';
import {
  ACTIVE_STATUSES,
  AUTO_LINE,
  type Character,
  type Episode,
  type ImagePurpose,
  type Job,
  type Reference,
  type Scenario,
  type Scene,
  type SegmentPreview,
  type Shot,
  type ShotJobs,
  SPEECH_PAUSE_MS,
  type Work,
} from '@green-fruit/shared';
import type { Call } from '../agent/call.ts';
import { type DemoStory, STORIES } from './stories.ts';

/** 插画由 apps/worker/art 里的程序画出，和后台任务用的素材放在一起。 */
const readPicture = (name: string) =>
  readFile(new URL(`../../../worker/assets/demo/${name}.jpg`, import.meta.url));

/**
 * 建两部示例作品，走的是和网页一样的接口，所以和手工做出来的完全一样。图片是预先画好的插画，视频和配音由模拟模型
 * 生成，不联网，也不花钱。
 *
 * 先把两部作品建好就返回，里面的内容接着建，要等后台一个一个做完任务；filling 是全部建好的时候。
 */
export async function createSamples(
  call: Call,
): Promise<{ works: Work[]; filling: Promise<void> }> {
  // 作品按顺序建，列表里的先后才固定；里面的内容互不相关，同时建更快。
  const works: Work[] = [];
  for (const { work } of STORIES) {
    // 写明用模拟的：主人可能已经把新作品的默认改成会花钱的。
    const input = { requestId: crypto.randomUUID(), videoModel: DEFAULT_VIDEO_MODEL_ID, ...work };
    works.push(await call<Work>('POST', '/api/works', input));
  }
  const filling = Promise.all(
    STORIES.map((story, index) => createStory(call, works[index] as Work, story)),
  ).then(() => {});
  return { works, filling };
}

async function createStory(call: Call, work: Work, story: DemoStory) {
  const create = <T>(url: string, body: object) =>
    call<T>('POST', url, { requestId: crypto.randomUUID(), ...body });
  const change = <T>(url: string, version: number, body: object) =>
    call<T>('PATCH', url, { version, saveId: crypto.randomUUID(), ...body });
  const approve = async (url: string, pictures: [ImagePurpose, Buffer][]) => {
    for (const [purpose, picture] of pictures) {
      const query = new URLSearchParams({ requestId: crypto.randomUUID(), purpose });
      await call('POST', `${url}/images?${query}`, picture);
    }
    const seen = await call<Reference>('GET', url);
    await call('POST', `${url}/approvals`, {
      version: seen.version,
      imageIds: seen.images.map((image) => image.id),
      ...(seen.character ? { characterVersion: seen.character.version } : {}),
    });
  };

  const people = new Map<string, { characterId: string; lookId: string }>();
  for (const { name, aliases, appearance, voiceId, look, description, picture } of story.people) {
    const character = await create<Character>(`/api/works/${work.id}/characters`, {
      name,
      appearance,
    });
    await change(`/api/characters/${character.id}`, character.version, { voiceId, aliases });
    const created = await create<Reference>(`/api/characters/${character.id}/looks`, {
      name: look,
      description,
    });
    const purposes = ['front', 'side', 'face'] as const;
    await approve(
      `/api/looks/${created.id}`,
      await Promise.all(
        purposes.map(
          async (purpose): Promise<[ImagePurpose, Buffer]> => [
            purpose,
            await readPicture(`${picture}-${purpose}`),
          ],
        ),
      ),
    );
    people.set(name, { characterId: character.id, lookId: created.id });
  }
  const locations: { id: string; picture: string }[] = [];
  for (const { picture, ...place } of story.locations) {
    const { id } = await create<Reference>(`/api/works/${work.id}/locations`, place);
    locations.push({ id, picture });
  }
  // 作品封面用最后定稿的地点，所以这一集发生的地方放在最后。
  for (const { id, picture } of locations.toReversed()) {
    await approve(`/api/locations/${id}`, [['wide', await readPicture(picture)]]);
  }

  const episode = await create<Episode>(`/api/works/${work.id}/episodes`, {
    title: story.episode,
  });
  const scene = await create<Scene>(`/api/episodes/${episode.id}/scenes`, {
    locationId: locations[0]?.id,
    time: story.time,
  });
  const find = (name: string) => {
    const person = people.get(name);
    if (!person) throw new Error(`示例里没有这个角色：${name}`);
    return person;
  };

  for (const plan of story.shots) {
    const empty = await create<Shot>(`/api/scenes/${scene.id}/shots`, {});
    if (!plan.action) continue;
    const lines = (plan.lines ?? []).map(({ speaker, text, tone = '' }) => ({
      id: crypto.randomUUID(),
      characterId: find(speaker).characterId,
      text,
      tone,
      offscreen: false,
      pauseMs: SPEECH_PAUSE_MS,
      delivery: AUTO_LINE,
    }));
    const shot = await change<Shot>(`/api/shots/${empty.id}`, empty.version, {
      durationMs: (plan.seconds ?? 5) * 1000,
      size: plan.size ?? null,
      cameraMove: plan.cameraMove ?? null,
      action: plan.action,
      cast: plan.cast.map(find),
      lines,
    });
    if (plan.blocking) {
      const { id, version } = shot.segment;
      await change(`/api/segments/${id}`, version, { blocking: plan.blocking });
    }
    if (lines.length > 0 && !plan.silent) await speak(call, shot);
    for (const scenario of plan.videos ?? []) await generate(call, shot, scenario);
    if (plan.select) await select(call, shot, plan.select);
    if (plan.changeLine) {
      const [first, ...rest] = lines;
      await change(`/api/shots/${shot.id}`, shot.version, {
        lines: [{ ...first, text: plan.changeLine }, ...rest],
      });
    }
  }
}

async function speak(call: Call, shot: Shot) {
  const { lines } = await call<ShotJobs>('GET', `/api/shots/${shot.id}/jobs`);
  await call('POST', `/api/shots/${shot.id}/speech`, {
    requestId: crypto.randomUUID(),
    lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
  });
  await settle(call, shot);
}

async function generate(call: Call, shot: Shot, scenario: Scenario) {
  const { quote, problems } = await call<SegmentPreview>(
    'GET',
    `/api/segments/${shot.segment.id}/preview`,
  );
  if (!quote) throw new Error(`示例镜头 ${shot.number} 不能生成：${problems.join('；')}`);
  await call<Job>('POST', `/api/segments/${shot.segment.id}/videos`, {
    requestId: crypto.randomUUID(),
    fingerprint: quote.fingerprint,
    scenario,
  });
  await settle(call, shot);
}

async function select(call: Call, shot: Shot, number: number) {
  const { candidates } = await call<ShotJobs>('GET', `/api/shots/${shot.id}/jobs`);
  await call('POST', `/api/segments/${shot.segment.id}/selection`, {
    // 新的在前，所以从后往前数。
    jobId: candidates.at(-number)?.jobId,
    replaces: null,
  });
}

/** 等这个镜头的任务都有结果。 */
async function settle(call: Call, shot: Shot) {
  for (let waited = 0; waited < 120_000; waited += 100) {
    const { jobs } = await call<ShotJobs>('GET', `/api/shots/${shot.id}/jobs`);
    if (!jobs.some((job) => ACTIVE_STATUSES.includes(job.status))) return;
    await sleep(100);
  }
  throw new Error(`镜头 ${shot.number} 的任务等了很久没有结果`);
}
