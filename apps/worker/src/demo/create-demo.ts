import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createDatabase, createPool, postgresConfigFromEnv } from '@green-fruit/db';
import { createDiskMediaStore, mediaDirectoryFromEnv, requireFfmpeg } from '@green-fruit/media';
import { DEFAULT_VIDEO_MODEL_ID } from '@green-fruit/models';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import {
  createSimulatedSpeechVendor,
  createSimulatedVideoVendor,
} from '@green-fruit/models/simulated';
import {
  ACTIVE_STATUSES,
  type Character,
  type CurrentUser,
  type Episode,
  type ImagePurpose,
  type Job,
  newPasswordSchema,
  type Reference,
  type Scenario,
  type Scene,
  type SegmentPreview,
  type Shot,
  type ShotJobs,
  usernameSchema,
  type Work,
} from '@green-fruit/shared';
import { createAccount } from '../../../api/src/accounts.ts';
import { buildApp } from '../../../api/src/app.ts';
import { readPassword } from '../../../api/src/cli/password.ts';
import { textModelOpener } from '../text-model.ts';
import { onlyVendors } from '../vendors.ts';
import { runWorker } from '../worker.ts';
import { type DemoStory, STORIES } from './stories.ts';

/** 示例里的模拟供应商快一些，不用等很久。 */
const STEP_MS = 100;
const ORIGIN = 'http://127.0.0.1';

const readPicture = (name: string) =>
  readFile(new URL(`../../assets/demo/${name}.jpg`, import.meta.url));

/**
 * 在没有作品的数据库里建好两部示例作品，方便试用。走的是和网页一样的接口和后台任务，
 * 所以数据和手工做出来的完全一样。图片是预先画好的插画，视频和配音由模拟模型生成，不联网，也不花钱。
 */
async function main() {
  const { values } = parseArgs({ options: { username: { type: 'string' } } });
  const username = usernameSchema.safeParse(values.username ?? '');
  if (!username.success) {
    throw new Error(
      `${username.error.issues[0]?.message}\n用法：npm run demo:create -- --username 用户名`,
    );
  }

  const pool = createPool(postgresConfigFromEnv(), () => {});
  const db = createDatabase(pool);
  const stop = new AbortController();
  let worker: Promise<void> | undefined;
  try {
    const users = await db
      .selectFrom('users')
      .select('username')
      .execute()
      .catch((error) => {
        if (error.code === '42P01')
          throw new Error('数据库还没有建表，请先执行 npm run db:migrate');
        throw error;
      });
    // 先检查，再做任何改动。
    if (await db.selectFrom('works').select('id').limit(1).executeTakeFirst()) {
      throw new Error(
        '数据库里已经有作品，为了不混在一起，没有写入任何内容。\n如果是上次建到一半中断了，或者想重新开始，请照 README 的“想清空重来时”做，再执行一次',
      );
    }
    const exists = users.some((user) => user.username === username.data);
    if (!exists && users.length > 0) {
      throw new Error(`没有用户 ${username.data}。请用已有的管理员账号`);
    }
    await requireFfmpeg();
    const media = await createDiskMediaStore(mediaDirectoryFromEnv());

    if (!exists) console.log(`会新建管理员 ${username.data}，请设置密码`);
    const password = await readPassword({ repeat: !exists });
    if (!exists) {
      const checked = newPasswordSchema.safeParse(password);
      if (!checked.success) throw new Error(checked.error.issues[0]?.message);
      await createAccount(db, { username: username.data, password, role: 'admin' });
    }

    const app = await buildApp({
      pool,
      media,
      webRoot: '/nonexistent',
      config: {
        sessionSecret: randomBytes(32).toString('hex'),
        appOrigin: ORIGIN,
        trustedProxies: [],
        models: modelRuntimeFromEnv({}),
        hasAgentDoor: false,
      },
      logStream: { write: () => {} },
    });
    const call = await signIn(app, username.data, password);
    const vendor = { db, media, stepMs: STEP_MS };
    worker = runWorker(
      {
        db,
        media,
        openVideo: onlyVendors(createSimulatedVideoVendor(vendor)),
        openImage: async () => ({ problem: '示例作品不出图' }),
        openSpeech: async () => createSimulatedSpeechVendor(vendor),
        retryMs: STEP_MS,
        openTextModel: textModelOpener({
          db,
          runtime: modelRuntimeFromEnv({}),
          simulatedDelayMs: STEP_MS,
        }),
      },
      pool,
      stop.signal,
      100,
    );
    // 作品按顺序建，列表里的先后才固定；里面的内容互不相关，同时建更快。
    const works: Work[] = [];
    for (const { work } of STORIES) {
      // 写明用模拟的：主人可能已经把新作品的默认改成会花钱的。
      const input = { requestId: crypto.randomUUID(), videoModel: DEFAULT_VIDEO_MODEL_ID, ...work };
      works.push(await call('POST', '/api/works', input));
    }
    await Promise.all(
      STORIES.map((story, index) => createStory(call, works[index] as Work, story)),
    );
    await call('DELETE', '/api/session');
    await app.close();
    console.log(`示例作品已建好。启动后用 ${username.data} 登录，就能在作品列表里看到`);
  } finally {
    stop.abort();
    await worker;
    await db.destroy();
  }
}

type Call = <T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: object,
) => Promise<T>;

/** 像浏览器一样登录并发请求，不占用端口。 */
async function signIn(
  app: Awaited<ReturnType<typeof buildApp>>,
  username: string,
  password: string,
): Promise<Call> {
  let cookie = '';
  const call = async (method: Parameters<Call>[0], url: string, body?: object) => {
    const isFile = Buffer.isBuffer(body);
    const response = await app.inject({
      method,
      url,
      headers: {
        host: new URL(ORIGIN).host,
        origin: ORIGIN,
        cookie,
        ...(isFile ? { 'content-type': 'application/octet-stream' } : {}),
      },
      ...(body ? { payload: body } : {}),
    });
    const [session] = response.cookies;
    if (session) cookie = `${session.name}=${session.value}`;
    if (response.statusCode >= 400) throw new Error(response.json().message);
    return response.body ? response.json() : undefined;
  };
  const user: CurrentUser = await call('POST', '/api/session', { username, password });
  if (user.role !== 'admin') throw new Error('要用管理员账号，因为示例要设置预算上限');
  return call as Call;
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

  console.log(`正在建“${work.name}”`);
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
    console.log(`${work.name}  镜头 ${empty.number}`);
    if (!plan.action) continue;
    const lines = (plan.lines ?? []).map(({ speaker, text, tone = '' }) => ({
      id: crypto.randomUUID(),
      characterId: find(speaker).characterId,
      text,
      tone,
      offscreen: false,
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

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
