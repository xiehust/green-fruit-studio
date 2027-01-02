import { WRITABLE_WHEN_ARCHIVED } from '@green-fruit/db';
import type {
  BatchQuote,
  EpisodeRescripts,
  FinalView,
  Music,
  PartialQuote,
  Reference,
  Rescript,
  RescriptPreview,
  SegmentPreviz,
  Voice,
} from '@green-fruit/shared';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { chooseImages, imageClient } from '../../../test/support/image-settings.ts';
import { makeImage } from '../../../test/support/images.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import {
  runBreakdowns,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { makeVideo } from '../../../test/support/videos.ts';
import { change, completeImages, completeJobs, settingsClient } from './support.ts';

/**
 * 归档的作品，每一个写的接口都要拦住。照着登记的接口逐条查，新加的自动在里面：要么在下面写明怎样发一个平常会成功的
 * 请求，要么写明为什么不用拦。同一个请求，归档时要被拦下、一处都没有变，取回来之后要能做成，这样才知道拦住它的真的
 * 是归档，不是请求本来就不对。
 */
vi.setConfig({ testTimeout: 120_000 });
let studio: Studio;
let me: ScriptClient;
let settings: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio();
  const client = await studio.signedIn('owner', 'admin');
  me = scriptClient(client);
  settings = settingsClient(client);
});
afterAll(() => studio.stop());

/** 不属于某一部作品的，和归档没有关系。 */
const NOT_ABOUT_A_WORK = [
  'POST /api/session',
  'DELETE /api/session',
  'POST /api/members',
  'POST /api/members/:id/disable',
  'POST /api/works', // 新建的不会是归档的
  'POST /api/samples',
  'POST /api/viewing',
  'POST /api/providers',
  'PATCH /api/providers/:id',
  'DELETE /api/providers/:id',
  'POST /api/providers/:id/models',
  'POST /api/providers/:id/test',
  'POST /api/providers/:id/disable',
  'POST /api/providers/:id/restore',
  'PATCH /api/text-models/:id',
  'DELETE /api/text-models/:id',
  'POST /api/text-models/:id/test',
  'POST /api/text-models/:id/disable',
  'POST /api/text-models/:id/restore',
  'PATCH /api/purposes/:purpose',
  'PATCH /api/purposes/look_image',
  'PATCH /api/purposes/location_image',
  'PATCH /api/video-default',
  'POST /api/agent/stop',
  'POST /api/agent/resume',
];
/** 只算给人看，不写。 */
const READS = [
  'POST /api/batches/quote',
  'POST /api/sounds/quote',
  'POST /api/segments/regroup/preview',
  'POST /api/episodes/:id/rescript/preview',
  'POST /api/script-episodes/:id/partial-quote',
];
/** 归档之后也要能做的，以及为什么。都有别的测试。 */
const ALLOWED: Record<string, string> = {
  'POST /api/works/archive': '归档',
  'POST /api/works/restore': '取回来',
  'POST /api/works/:id/deletion': '只能删归档了的',
  'POST /api/home/dismissals': '只是收起首页的提醒',
  'POST /api/jobs/:id/cancel': '结清：取消',
  'POST /api/batches/:id/cancel': '结清：取消一批',
  'POST /api/works/:id/held-jobs/cancel': '结清：取消停下的',
  'POST /api/agent/unfinished/cancel': '结清：取消 agent 提的',
  'POST /api/jobs/:id/stop-waiting': '结清：不再等',
  'POST /api/jobs/:id/resume': '结清：接着查已经交出去的，不会再交',
  'POST /api/jobs/:id/retry-download': '收回已经付过钱的结果',
  'POST /api/jobs/:id/received': '收回已经付过钱的结果',
  'POST /api/jobs/:id/resolve': '结清：状态不明的怎么算',
  'POST /api/exports/:id/cancel': '不再做导出',
  'POST /api/segments/:id/previz/seen': '只记下带主人看过，白模不变',
  'POST /api/approvals/:id/decline': '不批准，不花钱',
  'DELETE /api/works/:id/allowance': '收回额度，不花钱',
  'POST /api/agent/activities/:id/undo': '照着别的接口做，那边会拦；取回来也走这里',
};

/** 要先有 agent 提的、停下来的，才发得出去，在 archive.test.ts 里查；要真的机器拍过视频的，在 location-sound.test.ts 里。 */
const ELSEWHERE = [
  'POST /api/sounds',
  // 要有音乐机器和做好的歌，在 music.test.ts 里。
  'POST /api/works/:id/music/pieces',
  'POST /api/works/:id/music/choices',
  'POST /api/musics/:id/parts',
  // 要是一支选好歌的 MV，在 song-cut.test.ts 里。
  'POST /api/episodes/:id/song-cut',
  'POST /api/episodes/:id/song',
  'PATCH /api/musics/:id/lines',
  // 要有真的配音，在 revoicing.test.ts 里。
  'POST /api/characters/:id/reference-voices',
  'POST /api/characters/:id/reference-voices/:voiceId/approve',
  'POST /api/approvals/:id/approve',
  'POST /api/works/:id/held-jobs/confirm',
  'POST /api/script-episodes/:id/agent-breakdowns',
];

interface Attempt {
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
}
type Story = Awaited<ReturnType<typeof tell>>;
const id = () => crypto.randomUUID();
const FILE = { headers: { 'content-type': 'application/octet-stream' } };
const get = async <T>(url: string): Promise<T> => {
  const response = await me.send('GET', url);
  expect([url, response.statusCode]).toEqual([url, 200]);
  return response.json();
};

/** 一部什么都有的作品：定好稿的设定、有配音和候选的镜头、剧本和拆分稿、音乐、导出。 */
async function tell() {
  const story = await settings.newReadyShot({ texts: ['你来了。', '嗯。'] });
  const { work, scene, episode, shot } = story;
  await settings.speak(shot.id);
  await completeJobs(studio);
  await settings.submitVideo(await settings.readShot(shot.id));
  await completeJobs(studio);
  const second = await settings.saveShot(await settings.newShot(scene.id), {
    cast: shot.cast,
    action: '转身',
  });
  const third = await settings.newShot(scene.id);
  const otherScene = await settings.newScene(episode.id, story.location.id);
  const otherEpisode = await settings.newEpisode(work.id);
  const { episodes } = await me.paste(work.id, SCRIPT.join('\n'));
  const scriptEpisodeId = episodes[0]?.id ?? '';
  await me.submit(work.id, [scriptEpisodeId]);
  await runBreakdowns(studio);
  const music = await me.send(
    'POST',
    `/api/works/${work.id}/musics?${new URLSearchParams({ requestId: id(), name: '雨夜' })}`,
    { body: await makeRecording(), ...FILE },
  );
  expect(music.statusCode).toBe(201);
  return {
    ...story,
    ...{ second, third, otherScene, otherEpisode, scriptEpisodeId },
    music: music.json<Music>(),
  };
}
const SCRIPT = [
  '第 1 集 重逢',
  '1-1 旧站台 夜 外',
  '雨水顺着生锈的站牌往下淌，灯光忽明忽暗。',
  '阿栀：你怎么还站在这里，不进去躲一躲雨？',
  '远处传来汽笛声，两个人同时抬起头。',
];

const PREVIZ = `const a = person('阿栀', { at: [-2, 0] })
a.run([0, 2], [1, 0])
camera(1, { look: a, height: 1.2 })`;

const versioned = ({ version }: { version: number }, changes: object) => change(version, changes);
const readShot = ({ shot }: Story) => settings.readShot(shot.id);
const readLook = ({ look }: Story) => get<Reference>(`/api/looks/${look.id}`);
const readLocation = ({ location }: Story) => get<Reference>(`/api/locations/${location.id}`);
const referenceUrl = ({ kind, id: own }: Pick<Reference, 'kind' | 'id'>) =>
  `/api/${kind === 'look' ? 'looks' : 'locations'}/${own}`;
const readFinal = ({ episode }: Story) => get<FinalView>(`/api/episodes/${episode.id}/final`);

const upload = async (seen: Reference, purpose: string): Promise<Attempt> => {
  const replaces = seen.images.find((image) => image.purpose === purpose)?.id;
  const query = new URLSearchParams({
    requestId: id(),
    purpose,
    ...(replaces ? { replaces } : {}),
  });
  return { url: `${referenceUrl(seen)}/images?${query}`, body: await makeImage(), ...FILE };
};
const approval = (seen: Reference): Attempt => ({
  url: `${referenceUrl(seen)}/approvals`,
  body: {
    version: seen.version,
    ...(seen.character ? { characterVersion: seen.character.version } : {}),
    imageIds: seen.images.map((image) => image.id),
  },
});
const generation = async (seen: Pick<Reference, 'kind' | 'id'>): Promise<Attempt> => {
  const { targets } = await imageClient(me, seen).read();
  const [quote] = targets;
  return {
    url: `${referenceUrl(seen)}/generated-images`,
    body: {
      ...{ requestId: id(), fingerprint: quote?.fingerprint, target: quote?.target },
      ...{ manual: null, revise: null, count: 1 },
    },
  };
};
const recoloring = async (seen: Pick<Reference, 'kind' | 'id'>): Promise<Attempt> => {
  const { recolor, candidates } = await imageClient(me, seen).read();
  return {
    url: `${referenceUrl(seen)}/recolored-images`,
    body: {
      ...{ requestId: id(), fingerprint: recolor?.fingerprint, jobId: candidates[0]?.jobId },
      ...{ thing: '头发', color: '深蓝', count: 1 },
    },
  };
};
const choice = async (seen: Pick<Reference, 'kind' | 'id'>, purposes: string[]) => {
  const { candidates } = await imageClient(me, seen).read();
  const { images } = await get<Reference>(referenceUrl(seen));
  return {
    url: `${referenceUrl(seen)}/chosen-images`,
    body: {
      jobId: candidates[0]?.jobId,
      slots: purposes.map((purpose) => {
        const replaces = images.find((image) => image.purpose === purpose)?.id;
        return { purpose, ...(replaces ? { replaces } : {}) };
      }),
    },
  };
};

/** 每个写的接口，发一个平常会成功的请求。先后有关系：删除的在最后。 */
const WRITES: Record<string, (story: Story) => Promise<Attempt> | Attempt> = {
  'PATCH /api/works/:id': async ({ work }) => {
    const { version } = await get<{ version: number }>(`/api/works/${work.id}`);
    return { url: `/api/works/${work.id}`, body: change(version, { name: '改了名字' }) };
  },
  'POST /api/works/:id/characters': ({ work }) => ({
    url: `/api/works/${work.id}/characters`,
    body: { requestId: id(), name: '陆沉', appearance: '' },
  }),
  'PATCH /api/characters/:id': async ({ character }) => ({
    url: `/api/characters/${character.id}`,
    body: versioned(await get(`/api/characters/${character.id}`), { appearance: '短发' }),
  }),
  'POST /api/characters/:id/looks': ({ character }) => ({
    url: `/api/characters/${character.id}/looks`,
    body: { requestId: id(), name: '冬装', description: '' },
  }),
  'PATCH /api/looks/:id': async (story) => ({
    url: `/api/looks/${story.look.id}`,
    body: versioned(await readLook(story), { description: '旧大衣' }),
  }),
  'POST /api/works/:id/locations': ({ work }) => ({
    url: `/api/works/${work.id}/locations`,
    body: { requestId: id(), name: '车厢', description: '' },
  }),
  'PATCH /api/locations/:id': async (story) => ({
    url: `/api/locations/${story.location.id}`,
    body: versioned(await readLocation(story), { description: '长椅换过了' }),
  }),
  'POST /api/looks/:id/images': async (story) => upload(await readLook(story), 'front'),
  'POST /api/locations/:id/images': async (story) => upload(await readLocation(story), 'wide'),
  'POST /api/looks/:id/approvals': async (story) => approval(await readLook(story)),
  'POST /api/locations/:id/approvals': async (story) => approval(await readLocation(story)),
  'POST /api/looks/:id/sheet': ({ look }) => ({
    url: `/api/looks/${look.id}/sheet`,
    body: { sheet: { figure: 'man', outfit: 'coat', hair: 'short' } },
  }),
  'POST /api/looks/:id/generated-images': ({ look }) => generation(look),
  'POST /api/locations/:id/generated-images': ({ location }) => generation(location),
  'POST /api/looks/:id/chosen-images': ({ look }) => choice(look, ['front', 'side', 'face']),
  'POST /api/locations/:id/chosen-images': ({ location }) => choice(location, ['wide']),
  'POST /api/looks/:id/recolored-images': ({ look }) => recoloring(look),
  'POST /api/locations/:id/recolored-images': ({ location }) => recoloring(location),
  'POST /api/looks/:id/disable': ({ look }) => ({ url: `/api/looks/${look.id}/disable` }),
  'POST /api/looks/:id/restore': ({ look }) => ({ url: `/api/looks/${look.id}/restore` }),
  'POST /api/characters/:id/disable': ({ character }) => ({
    url: `/api/characters/${character.id}/disable`,
  }),
  'POST /api/characters/:id/restore': ({ character }) => ({
    url: `/api/characters/${character.id}/restore`,
  }),
  'POST /api/locations/:id/disable': ({ location }) => ({
    url: `/api/locations/${location.id}/disable`,
  }),
  'POST /api/locations/:id/restore': ({ location }) => ({
    url: `/api/locations/${location.id}/restore`,
  }),

  'POST /api/works/:id/episodes': ({ work }) => ({
    url: `/api/works/${work.id}/episodes`,
    body: { requestId: id(), title: '新的一集' },
  }),
  'PATCH /api/episodes/:id': async ({ episode }) => ({
    url: `/api/episodes/${episode.id}`,
    body: versioned(await get(`/api/episodes/${episode.id}`), { title: '重逢' }),
  }),
  'POST /api/episodes/:id/move': ({ episode, otherEpisode }) => ({
    url: `/api/episodes/${episode.id}/move`,
    body: { after: otherEpisode.id },
  }),
  'POST /api/episodes/:id/scenes': ({ episode, location }) => ({
    url: `/api/episodes/${episode.id}/scenes`,
    body: { requestId: id(), locationId: location.id, time: '' },
  }),
  'PATCH /api/scenes/:id': ({ scene }) => ({
    url: `/api/scenes/${scene.id}`,
    body: versioned(scene, { time: '清晨' }),
  }),
  'POST /api/scenes/:id/move': ({ scene, otherScene }) => ({
    url: `/api/scenes/${scene.id}/move`,
    body: { after: otherScene.id },
  }),
  'POST /api/scenes/:id/shots': ({ scene }) => ({
    url: `/api/scenes/${scene.id}/shots`,
    body: { requestId: id() },
  }),
  'POST /api/shots/:id/speech': async ({ shot }) => {
    const { lines } = await settings.shotJobs(shot.id);
    return {
      url: `/api/shots/${shot.id}/speech`,
      body: {
        requestId: id(),
        lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
      },
    };
  },
  'POST /api/lines/:id/recordings': async ({ shot }) => {
    const { lines } = await settings.shotJobs(shot.id);
    const [line] = lines;
    const query = new URLSearchParams({ requestId: id(), fingerprint: line?.fingerprint ?? '' });
    return {
      url: `/api/lines/${line?.lineId}/recordings?${query}`,
      body: await makeRecording(),
      ...FILE,
    };
  },
  'POST /api/lines/:id/selection': async ({ shot }) => {
    const { lines } = await settings.shotJobs(shot.id);
    const [line] = lines;
    return {
      url: `/api/lines/${line?.lineId}/selection`,
      body: { jobId: line?.takes.at(-1)?.jobId, replaces: null },
    };
  },
  'POST /api/segments/:id/videos': async (story) => {
    const { segment } = await readShot(story);
    const { quote } = await get<{ quote: { fingerprint: string } | null }>(
      `/api/segments/${segment.id}/preview`,
    );
    return {
      url: `/api/segments/${segment.id}/videos`,
      body: { requestId: id(), fingerprint: quote?.fingerprint },
    };
  },
  'POST /api/batches': async ({ second }) => {
    const options = { scope: { kind: 'segments', ids: [second.segment.id] } };
    const quoted = await me.send('POST', '/api/batches/quote', { body: options });
    const { fingerprint } = quoted.json<BatchQuote>();
    return { url: '/api/batches', body: { ...options, requestId: id(), fingerprint } };
  },
  'POST /api/episodes/:id/selections': async ({ episode, second }) => {
    const { candidates } = await settings.shotJobs(second.id);
    return {
      url: `/api/episodes/${episode.id}/selections`,
      body: { choices: [{ segmentId: second.segment.id, jobId: candidates[0]?.jobId }] },
    };
  },
  'POST /api/segments/:id/selection': async ({ shot }) => {
    const { candidates } = await settings.shotJobs(shot.id);
    return {
      url: `/api/segments/${shot.segment.id}/selection`,
      body: { jobId: candidates[0]?.jobId, replaces: null },
    };
  },
  'PATCH /api/shots/:id': async (story) => ({
    url: `/api/shots/${story.shot.id}`,
    body: versioned(await readShot(story), { action: '抬头看灯' }),
  }),
  'POST /api/jobs/:id/accept-changes': async ({ shot }) => {
    const { candidates } = await settings.shotJobs(shot.id);
    const old = candidates.find(({ changes }) => changes.length > 0);
    return {
      url: `/api/jobs/${old?.jobId}/accept-changes`,
      body: { fingerprint: old?.changesFingerprint },
    };
  },
  'PATCH /api/segments/:id': async (story) => {
    const { segment } = await readShot(story);
    return {
      url: `/api/segments/${segment.id}`,
      body: versioned(segment, { blocking: '阿栀在左' }),
    };
  },
  'POST /api/shots/:id/opening-use': ({ shot }) => ({
    url: `/api/shots/${shot.id}/opening-use`,
    body: {
      ...{ fromOpening: false, withPlate: null },
      replaces: { fromOpening: true, withPlate: null },
    },
  }),
  'POST /api/segments/:id/speaking': ({ shot }) => ({
    url: `/api/segments/${shot.segment.id}/speaking`,
    body: { speaking: 'dubbed', replaces: null },
  }),
  'POST /api/segments/:id/video-model': ({ third }) => ({
    url: `/api/segments/${third.segment.id}/video-model`,
    body: { videoModel: 'simulated:magi-2', replaces: null },
  }),
  'POST /api/segments/:id/previz': ({ second }) => ({
    url: `/api/segments/${second.segment.id}/previz`,
    body: { requestId: id(), replaces: null, code: PREVIZ },
  }),
  'POST /api/segments/:id/previz/choice': async ({ second }) => {
    const url = `/api/segments/${second.segment.id}/previz`;
    const { current } = await get<SegmentPreviz>(url);
    return { url: `${url}/choice`, body: { previzId: null, replaces: current?.id } };
  },
  'POST /api/shots/:id/move': ({ shot, third }) => ({
    url: `/api/shots/${third.id}/move`,
    body: { after: shot.id },
  }),
  'POST /api/segments/regroup': async ({ second, third }) => {
    const [a, b] = [await settings.readShot(third.id), await settings.readShot(second.id)];
    return {
      url: '/api/segments/regroup',
      body: { segments: [a.segment.id, b.segment.id], groups: [[a.id, b.id]] },
    };
  },
  'PATCH /api/episodes/:id/final-cut': async (story) => ({
    url: `/api/episodes/${story.episode.id}/final-cut`,
    body: versioned((await readFinal(story)).cut, { fadesIn: true }),
  }),
  'POST /api/episodes/:id/exports': async (story) => {
    const { fingerprint } = await readFinal(story);
    return {
      url: `/api/episodes/${story.episode.id}/exports`,
      body: { requestId: id(), kind: 'video', fingerprint },
    };
  },
  'DELETE /api/exports/:id': async ({ work }) => {
    // 正在排的不能删，当作做完了。
    const row = await studio.db
      .updateTable('exports')
      .set({ status: 'failed', finished_at: new Date(), problem: '测试' })
      .where('work_id', '=', work.id)
      .returning('id')
      .executeTakeFirstOrThrow();
    return { url: `/api/exports/${row.id}` };
  },
  'POST /api/shots/:id/videos': async ({ shot }) => ({
    url: `/api/shots/${shot.id}/videos?${new URLSearchParams({ requestId: id(), name: '海边.mp4' })}`,
    body: await makeVideo({ size: '360x640', seconds: 1 }),
    ...FILE,
  }),
  'POST /api/works/:id/musics': async ({ work }) => ({
    url: `/api/works/${work.id}/musics?${new URLSearchParams({ requestId: id(), name: '第二段' })}`,
    body: await makeRecording(),
    ...FILE,
  }),
  'DELETE /api/musics/:id': ({ music }) => ({ url: `/api/musics/${music.id}` }),
  'POST /api/works/:id/voice-samples': async ({ work }) => {
    const voices = await get<Voice[]>('/api/voices');
    const voice = voices.find(({ sample }) => sample?.fingerprint);
    return {
      url: `/api/works/${work.id}/voice-samples`,
      body: { requestId: id(), voiceId: voice?.id, fingerprint: voice?.sample?.fingerprint },
    };
  },
  'POST /api/works/:id/allowance': ({ work }) => ({
    url: `/api/works/${work.id}/allowance`,
    body: { terms: { cents: 100, expiresAt: null }, seen: null },
  }),

  'POST /api/works/:id/scripts': ({ work }) => ({
    url: `/api/works/${work.id}/scripts`,
    body: { requestId: id(), name: '', text: SCRIPT.toSpliced(4, 1, '汽笛没有响。').join('\n') },
  }),
  'POST /api/works/:id/scripts/file': ({ work }) => ({
    url: `/api/works/${work.id}/scripts/file?${new URLSearchParams({ requestId: id(), fileName: '另一份.txt' })}`,
    body: Buffer.from('第 1 集 别处\n1-1 车厢 夜 内\n阿栀睡着了。'),
    ...FILE,
  }),
  'POST /api/works/:id/breakdowns': async ({ work, scriptEpisodeId }) => ({
    url: `/api/works/${work.id}/breakdowns`,
    body: await me.draftSubmission(work.id, [scriptEpisodeId]),
  }),
  'PATCH /api/breakdowns/:id': async ({ scriptEpisodeId }) => {
    const seen = await me.latest(scriptEpisodeId);
    return {
      url: `/api/breakdowns/${seen.id}`,
      body: {
        ...{ version: seen.version, saveId: id() },
        operations: [{ type: 'add_character', name: '路人' }],
      },
    };
  },
  'POST /api/breakdowns/:id/revert': async ({ scriptEpisodeId }) => {
    const seen = await me.latest(scriptEpisodeId);
    return {
      url: `/api/breakdowns/${seen.id}/revert`,
      body: { version: seen.version, saveId: id(), to: 1 },
    };
  },
  'POST /api/breakdowns/:id/confirm': async ({ scriptEpisodeId }) => {
    const seen = await me.settle(await me.latest(scriptEpisodeId));
    return {
      url: `/api/breakdowns/${seen.id}/confirm`,
      body: { requestId: id(), version: seen.version },
    };
  },
  'POST /api/episodes/:id/rescript': async (story) => {
    const { episodeId, next } = await prepareRescript(story);
    const url = `/api/episodes/${episodeId}/rescript`;
    const { fingerprint: seen, plan } = await get<Rescript>(`${url}?scriptEpisodeId=${next}`);
    const decisions = plan.changes.map((one) => ({
      key: one.key,
      choice: one.choices.includes('follow') && one.preset === null ? 'follow' : 'keep',
    }));
    const preview = await me.send('POST', `${url}/preview`, {
      body: { scriptEpisodeId: next, decisions, seen },
    });
    expect([preview.statusCode, preview.body]).toEqual([200, expect.anything()]);
    const { fingerprint } = preview.json<RescriptPreview>();
    return { url, body: { requestId: id(), scriptEpisodeId: next, decisions, fingerprint } };
  },
  'POST /api/rescripts/:id/undo': async (story) => {
    const { episodeId } = await prepareRescript(story);
    const { records } = await get<EpisodeRescripts>(`/api/episodes/${episodeId}/rescripts`);
    return { url: `/api/rescripts/${records[0]?.id}/undo`, body: {} };
  },
  'POST /api/script-episodes/:id/partial-split': async (story) => {
    const { next } = await prepareRescript(story);
    const quoted = await me.send('POST', `/api/script-episodes/${next}/partial-quote`, {
      body: { paragraphs: [3] },
    });
    const { fingerprint, lastJobId } = quoted.json<PartialQuote>();
    return {
      url: `/api/script-episodes/${next}/partial-split`,
      body: { requestId: id(), fingerprint, lastJobId, paragraphs: [3] },
    };
  },

  'DELETE /api/looks/:id/images/:imageId': async (story) => {
    const seen = await readLook(story);
    return { url: `/api/looks/${seen.id}/images/${seen.images[0]?.id}` };
  },
  'DELETE /api/locations/:id/images/:imageId': async (story) => {
    const seen = await readLocation(story);
    return { url: `/api/locations/${seen.id}/images/${seen.images[0]?.id}` };
  },
  'DELETE /api/shots/:id': ({ shot }) => ({ url: `/api/shots/${shot.id}` }),
  'DELETE /api/scenes/:id': ({ otherScene }) => ({ url: `/api/scenes/${otherScene.id}` }),
  'DELETE /api/episodes/:id': ({ otherEpisode }) => ({ url: `/api/episodes/${otherEpisode.id}` }),
  'DELETE /api/looks/:id': async ({ character }) => ({
    url: `/api/looks/${(await settings.newLook(character.id, '不要的')).id}`,
  }),
  'DELETE /api/characters/:id': async ({ work }) => ({
    url: `/api/characters/${(await settings.newCharacter(work.id, '不要的')).id}`,
  }),
  'DELETE /api/locations/:id': async ({ work }) => ({
    url: `/api/locations/${(await settings.newLocation(work.id, '不要的')).id}`,
  }),
};

/** 照剧本建好的那一集，和后来导入、可以换上的那一份。 */
async function prepareRescript({ work }: Story) {
  const row = await studio.db
    .selectFrom('episodes')
    .select('id')
    .where('work_id', '=', work.id)
    .where('script_episode_id', 'is not', null)
    .executeTakeFirstOrThrow();
  const next = await studio.db
    .selectFrom('script_episodes')
    .select('id')
    .where('work_id', '=', work.id)
    .where(sql<boolean>`paragraphs::text like '%汽笛没有响%'`)
    .executeTakeFirstOrThrow();
  return { episodeId: row.id, next: next.id };
}

/** 属于这部作品的每一张表，全部内容的校验值。归档之后照样能写的几张不看。 */
async function digest(workId: string) {
  const { rows: tables } = await sql<{ name: string }>`
    select relname as name from pg_class
      join pg_attribute on attrelid = pg_class.oid and attname = 'work_id'
      where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname`.execute(
    studio.db,
  );
  const guarded = tables.filter(({ name }) => !(name in WRITABLE_WHEN_ARCHIVED));
  const parts = guarded.map(
    ({ name }) => sql`
      select ${name}::text as name, count(*)::int as count,
        md5(coalesce(string_agg(one::text, '' order by one::text), '')) as digest
      from ${sql.table(name)} as one where work_id = ${workId}`,
  );
  const { rows } = await sql`${sql.join(parts, sql` union all `)} order by name`.execute(studio.db);
  const work = await studio.db
    .selectFrom('works')
    .selectAll()
    .where('id', '=', workId)
    .executeTakeFirstOrThrow();
  return { rows, work: { ...work, archived_at: null } };
}

const move = (what: 'archive' | 'restore', workId: string) =>
  me.send('POST', `/api/works/${what}`, { body: { workIds: [workId] } });

test('每一个写的接口都列在这里：要拦的，和不用拦的', () => {
  const writes = [...studio.app.registeredRoutes].filter(
    (route) => !/^(GET|HEAD|OPTIONS) /.test(route),
  );
  expect(writes.length).toBeGreaterThan(90);
  const listed = [
    ...Object.keys(WRITES),
    ...NOT_ABOUT_A_WORK,
    ...READS,
    ...Object.keys(ALLOWED),

    ...ELSEWHERE,
  ];
  // 自己加的那几条，和没有登记的一律 404 的那一条。
  const unknown = writes.filter((route) => !listed.includes(route) && !route.endsWith('/api/*'));
  expect(unknown).toEqual([]);
});

test('要拦的每一个：归档时拦下，一处都没有变；取回来之后同一个请求能做成', async () => {
  await chooseImages(me, { purposes: [] });
  const story = await tell();
  const { work } = story;
  const problems: string[] = [];
  for (const [route, prepare] of Object.entries(WRITES)) {
    const { url, body, headers } = await prepare(story);
    const [method = ''] = route.split(' ');
    const send = () =>
      me.send(method as 'POST', url, {
        ...(body === undefined ? {} : { body }),
        ...(headers ? { headers } : {}),
      });
    expect((await move('archive', work.id)).statusCode).toBe(200);
    const before = await digest(work.id);
    const refused = await send();
    if (refused.statusCode !== 409 || refused.json().error !== 'work_archived') {
      problems.push(`${route} 没有拦：${refused.statusCode} ${refused.body}`);
    }
    expect(await digest(work.id), route).toEqual(before);
    expect((await move('restore', work.id)).statusCode).toBe(200);
    const done = await send();
    if (done.statusCode >= 300)
      problems.push(`${route} 取回来也不行：${done.statusCode} ${done.body}`);
    // 刚提交的都做完，后面的才不会因为正在做而不行。
    if (/speech|videos|batches$/.test(route)) await completeJobs(studio);
    if (/generated|recolored/.test(route)) await completeImages(studio);
    if (/breakdowns|split/.test(route)) await runBreakdowns(studio);
  }
  expect(problems).toEqual([]);
});
