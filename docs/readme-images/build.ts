import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from '@green-fruit/media';
import {
  ACTIVE_STATUSES,
  type ImageGeneration,
  type ModelSettings,
  type SegmentPreview,
  type ShotJobs,
} from '@green-fruit/shared';
import { listeningOf, packZip } from '../../test/support/music-machine.ts';
import { singing } from './sound.ts';
import {
  LYRICS,
  MISHEARD,
  type Name,
  PEOPLE,
  PLACES,
  type Place,
  PREVIZ,
  SCENES,
  SCRIPT,
  SONG,
  TITLES,
  WORK,
} from './story.ts';
import { type ShotStudio, until } from './studio.ts';

/** 把《灯渡》一步一步做出来，和主人、agent 平常做的一样。分成几步，中间可以截图。 */

/** 画好的图放在哪里。 */
export type Art = (name: string) => string;

export async function connectModels({ send, keys, fakes }: ShotStudio) {
  const own = { auth: 'none' };
  for (const provider of [
    { protocol: 'minimax', name: 'MiniMax', auth: 'bearer', region: 'cn', key: keys.minimax },
    { protocol: 'sand_ai', name: 'Sand.ai', auth: 'bearer', key: keys.sandAi },
    { protocol: 'self_hosted_h3', name: 'H3 视频机器', ...own, baseUrl: fakes.h3.url },
    { protocol: 'self_hosted_h3_image', name: 'H3 出图机器', ...own, baseUrl: fakes.drawer.url },
    { protocol: 'self_hosted_yue2', name: '唱歌机器', ...own, baseUrl: fakes.singer.url },
    { protocol: 'self_hosted_stable_audio', name: '配乐机器', ...own, baseUrl: fakes.composer.url },
  ]) {
    await send('POST', '/api/providers', { requestId: crypto.randomUUID(), ...provider });
  }
  const { providers, purposes, videoDefault } = await send<ModelSettings>(
    'GET',
    '/api/model-settings',
  );
  const providerId = providers.find(({ protocol }) => protocol === 'self_hosted_h3_image')?.id;
  for (const { purpose, version } of purposes) {
    if (purpose !== 'look_image' && purpose !== 'location_image') continue;
    await send('PATCH', `/api/purposes/${purpose}`, {
      ...{ version, saveId: crypto.randomUUID() },
      image: { providerId, modelId: 'self-hosted:h3-image' },
    });
  }
  await send('PATCH', '/api/video-default', {
    ...{ version: videoDefault.version, saveId: crypto.randomUUID() },
    ...{ videoModel: 'self-hosted-h3', videoMode: 'batch' },
  });
}

/** 存剧本、拆镜头，停在等主人确认。 */
export async function splitScript({ use, send }: ShotStudio) {
  const { workId } = (await use('save_work', WORK)).data;
  const work = await send('GET', `/api/works/${workId}`);
  await send('PATCH', `/api/works/${workId}`, {
    ...{ version: work.version, saveId: crypto.randomUUID(), budgetLimitCents: 30_000 },
  });
  const added = await use('add_script', { workId, name: '', text: SCRIPT.join('\n') });
  const { scriptEpisodeId } = added.data.episodes[0];
  const draft = await use('submit_breakdown', {
    scriptEpisodeId,
    characters: Object.keys(PEOPLE).map((name) => ({ name, aliases: [] })),
    props: ['莲花纸灯', '旧木船'],
    scenes: SCENES.map(({ location, time, shots }) => ({
      ...{ location, time, setting: 'exterior' },
      shots: shots.map(({ paragraphs, size, camera, action, cast, lines, seconds }) => ({
        ...{ paragraphs, size, camera, action, cast, seconds },
        lines: lines.map((line) => ({ offscreen: false, ...line })),
      })),
    })),
    withoutShot: [
      { paragraph: 1, why: 'title' },
      ...SCENES.map(({ heading }) => ({ paragraph: heading, why: 'heading' })),
    ],
    notDialogue: [],
    owner_words: '拆成镜头，一句台词一个镜头',
  });
  return { workId, scriptEpisodeId, breakdownId: draft.data.breakdownId as string };
}

export async function confirmScript({ use }: ShotStudio, breakdownId: string) {
  const { version } = (await use('read_breakdown', { breakdownId })).data;
  const { data } = await use('confirm_breakdown', {
    ...{ breakdownId, version, owner_words: '可以，确认吧' },
  });
  return data as {
    episodeId: string;
    newLocations: { locationId: string; name: string }[];
    newCharacters: { characterId: string; lookId: string; name: string }[];
  };
}

/** 写角色和地点，出图，放进图位。 */
export async function drawPeople(
  { use, send, fakes }: ShotStudio,
  made: Awaited<ReturnType<typeof confirmScript>>,
  art: Art,
) {
  const findPerson = (name: Name) => {
    const found = made.newCharacters.find((one) => one.name === name);
    if (!found) throw new Error(`没有建好角色：${name}`);
    return found;
  };
  for (const name of Object.keys(PEOPLE) as Name[]) {
    const { characterId, lookId } = findPerson(name);
    const person = PEOPLE[name];
    const [character, look] = [
      (await use('read_settings', { characterId })).data,
      (await use('read_settings', { lookId })).data,
    ];
    await use('save_character', {
      ...{ characterId, version: character.version, appearance: person.appearance },
      voiceId: person.voiceId,
      look: { lookId, version: look.version, name: person.look, description: person.description },
    });
  }
  for (const [name, { description }] of Object.entries(PLACES)) {
    const found = made.newLocations.find((one) => one.name === name);
    if (!found) throw new Error(`没有建好地点：${name}`);
    const { version } = (await use('read_settings', { locationId: found.locationId })).data;
    await use('save_location', { locationId: found.locationId, version, description });
  }
  const targets = [
    ...(Object.keys(PEOPLE) as Name[]).map((name) => ({
      target: { lookId: findPerson(name).lookId },
      pictures: [1, 2].map((take) => art(`${PEOPLE[name].picture}-sheet-${take}`)),
    })),
    ...(Object.keys(PLACES) as Place[]).map((name) => ({
      target: {
        locationId: made.newLocations.find((one) => one.name === name)?.locationId as string,
      },
      pictures: [1, 2].map((take) => art(`${PLACES[name].picture}-${take}`)),
    })),
  ];
  for (const { target, pictures } of targets) {
    let drawn = 0;
    fakes.drawer.state.picture = () => {
      drawn += 1;
      return pictures[(drawn - 1) % pictures.length] as string;
    };
    const { data } = await use('generate', {
      images: [{ ...target, count: 2 }],
      owner_words: '先各出两张看看',
    });
    await use('check_jobs', { jobIds: data.jobIds, waitSeconds: 50 });
    const url = 'lookId' in target ? `looks/${target.lookId}` : `locations/${target.locationId}`;
    const { candidates } = await send<ImageGeneration>('GET', `/api/${url}/image-generation`);
    // 新的在前，最早的是 1 号。
    const first = candidates.at(-1);
    await use('use_image', { ...target, jobId: first?.jobId, number: 1 });
  }
  return targets.map(({ target }) => target);
}

interface BuiltShot {
  shotId: string;
  segmentId: string;
  plan: (typeof SCENES)[number]['shots'][number];
}

/** 定稿，写好每个镜头的英文，做配音。 */
export async function prepareShots(
  studio: ShotStudio,
  episodeId: string,
  targets: object[],
): Promise<BuiltShot[]> {
  const { use, send } = studio;
  await use('approve_reference', { items: targets, owner_words: '都可以，定稿' });
  const { data } = await use('read_episode', { episodeId });
  const ids = data.items.flatMap((one: { shotId?: string }) => (one.shotId ? [one.shotId] : []));
  const plans = SCENES.flatMap(({ shots }) => shots);
  const shots: BuiltShot[] = [];
  for (const [index, plan] of plans.entries()) {
    const shotId = ids[index];
    const shot = (await use('read_shot', { shotId })).data;
    await use('edit_shot', {
      ...{ shotId, version: shot.version },
      english: { text: plan.english, sound: 'quiet night water, soft crickets' },
    });
    shots.push({ shotId, segmentId: shot.segment.segmentId, plan });
    if (plan.lines.length > 0) {
      const { lines } = await send<ShotJobs>('GET', `/api/shots/${shotId}/jobs`);
      await send('POST', `/api/shots/${shotId}/speech`, {
        requestId: crypto.randomUUID(),
        lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
      });
      await settle(studio, shotId);
    }
  }
  return shots;
}

export async function settle({ send }: ShotStudio, shotId: string) {
  await until('镜头的任务做完', async () => {
    const { jobs } = await send<ShotJobs>('GET', `/api/shots/${shotId}/jobs`);
    return !jobs.some((job) => ACTIVE_STATUSES.includes(job.status));
  });
}

/** 用自己的 H3 拍，agent 一次最多 3 个，多的由主人在网页上再出。waits 为假时只提交，不等。 */
export async function film(
  studio: ShotStudio,
  shots: BuiltShot[],
  which: number,
  art: Art,
  { words, waits = true }: { words: string; waits?: boolean },
) {
  const { use, send, fakes } = studio;
  const { segmentId, shotId, plan } = shots[which - 1] as BuiltShot;
  const made = new Map<object, number>();
  fakes.h3.state.still = (request) => {
    // 同一个可能下载几次。
    if (!made.has(request)) made.set(request, made.size + 1);
    return art(`shot-${which}-${made.get(request)}`);
  };
  await use('generate', {
    scope: { kind: 'segments', ids: [segmentId] },
    ...{ candidates: Math.min(3, plan.takes), owner_words: words },
  });
  if (!waits) return;
  await settle(studio, shotId);
  for (let more = 3; more < plan.takes; more += 1) {
    const { quote } = await send<SegmentPreview>('GET', `/api/segments/${segmentId}/preview`);
    await send('POST', `/api/segments/${segmentId}/videos`, {
      ...{ requestId: crypto.randomUUID(), fingerprint: quote?.fingerprint },
      scenario: 'success',
    });
    await settle(studio, shotId);
  }
}

export async function choose(
  { use }: ShotStudio,
  shots: BuiltShot[],
  which: number[],
  words: string,
) {
  const videos = [];
  for (const number of which) {
    const { shotId, plan } = shots[number - 1] as BuiltShot;
    const { candidates } = (await use('read_shot', { shotId })).data;
    const found = candidates.find((one: { number: number }) => one.number === plan.chosen);
    videos.push({ shotId, jobId: found.jobId, number: plan.chosen });
  }
  await use('choose_candidate', { videos, owner_words: words });
}

export const addPreviz = ({ use }: ShotStudio, shots: BuiltShot[]) =>
  use('save_previz', {
    ...{ shotId: shots[3]?.shotId, code: PREVIZ, owner_words: '先排一下她怎么跑上桥' },
  });

/** 用官方的 MAGI-2 拍一个镜头要花钱，所以停在等主人批准。 */
export async function propose({ use }: ShotStudio, shots: BuiltShot[], which: number) {
  const { data } = await use('generate', {
    scope: { kind: 'segments', ids: [shots[which - 1]?.segmentId] },
    ...{ candidates: 2, videoModel: 'magi-2', mode: 'batch' },
    owner_words: '最后一个镜头用官方的 MAGI-2 出两个',
  });
  return data.approvalId as string;
}

const SONG_SECONDS = 58;
/** 一首歌机器交回来的样子，和 deploy/yue2 的 server.py 一样。 */
async function sing(take: number): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'gf-song-'));
  try {
    const [wav, flac] = [join(directory, 'song.wav'), join(directory, 'song.flac')];
    await writeFile(wav, singing(SONG_SECONDS, take * 7));
    await runFfmpeg(['-i', wav, '-ar', '48000', '-ac', '2'], flac);
    const listening = listeningOf(LYRICS, SONG_SECONDS);
    const { wanted, heard } = MISHEARD;
    const differences =
      take === MISHEARD.take
        ? [{ kind: 'different', at: listening.heard.indexOf(wanted), wanted, heard }]
        : [];
    return packZip({
      'song.flac': await readFile(flac),
      'result.json': JSON.stringify({ seconds: SONG_SECONDS, cut_short: false }),
      'score.abc': 'X:1',
      'listening.json': JSON.stringify({ ...listening, bpm: 76, differences }),
    });
  } finally {
    await rm(directory, { recursive: true });
  }
}

/** 出三首歌，选 2 号放进作品的音乐。 */
export async function makeSong({ use, fakes }: ShotStudio, workId: string): Promise<string> {
  for (const song of await Promise.all([1, 2, 3].map(sing))) {
    fakes.singer.next(() => ({ status: 200, body: song }));
  }
  await use('make_music', {
    ...{ workId, do: 'song', name: SONG.name, lyrics: LYRICS, style: SONG.style, count: 3 },
    owner_words: '词就用这版，出三首',
  });
  const { pieces } = (await use('read_music', { workId, waitSeconds: 50 })).data;
  const second = pieces.find((one: { number: number }) => one.number === 2);
  const chosen = await use('make_music', {
    ...{ workId, do: 'choose', jobId: second.jobId, number: 2, owner_words: '用 2 号' },
  });
  return chosen.data.musicId;
}

/** 配上音乐，开头加片名，片尾加名单。 */
export async function cutFinal({ use }: ShotStudio, episodeId: string, musicId: string) {
  const { version, seconds } = (await use('read_final', { episodeId })).data;
  await use('edit_final', {
    ...{ episodeId, version, fadesIn: true, fadesOut: true },
    music: { musicId, volume: 30, ducks: true, fadesOut: true },
    titles: TITLES(seconds),
    owner_words: '开头加上片名，配乐小声一点，片尾写上名单',
  });
}
