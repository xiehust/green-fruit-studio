import type { Ears, HeardWord } from '@green-fruit/media';
import {
  applyVoices,
  describeGaps,
  type EpisodeCanvas,
  type EpisodeTimeline,
  englishSourceOf,
  type FinalView,
  type ReferenceVoices,
  type Segment,
  type SegmentPreview,
  type Shot,
  type SoundOptions,
  type SoundQuote,
} from '@green-fruit/shared';
import { beforeEach, expect, test } from 'vitest';
import { readSamples } from '../../../packages/media/src/audio-video.ts';
import { connectAgent } from '../../../test/support/agent.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { FULL_H3 } from '../../../test/support/vllm-omni.ts';
import { change } from '../../api/test/support.ts';
import { createVoiceChecks } from '../src/voices.ts';
import { selfHostedForEachTest } from './self-hosted-support.ts';

/** 不先配音，画面和声音一次拍出来，照标准音说，见 ADR 0032。重说的在 revoicing.test.ts 里。 */
const { context, start, stop, choose, wait, record } = selfHostedForEachTest({
  serves: 'h3',
  protocol: 'self_hosted_h3',
  model: 'self-hosted-h3',
});
const TEXT = '末班车还有七分钟，我们快走。';
let characterId = '';

beforeEach(async () => {
  context.omni.state.models = [FULL_H3];
  const made = await context.me.newReadyShot({ texts: [TEXT] });
  context.shot = await context.me.saveShot(made.shot, { durationMs: 6000 });
  characterId = made.character.id;
  await choose(context.shot);
});

const readShot = () => context.me.readShot(context.shot.id);
const preview = async (): Promise<SegmentPreview> =>
  (await context.me.send('GET', `/api/segments/${context.shot.segment.id}/preview`)).json();
/** 标准音只要一段听得见的声音：直接写进数据库，做法在 revoicing.test.ts 里测过。 */
async function giveVoice(id: string) {
  const { studio, me } = context;
  const mediaId = crypto.randomUUID();
  const bytes = await makeRecording({ seconds: 5, options: ['-ac', '1', '-ar', '32000'] });
  await studio.media.write(mediaId, bytes);
  const { work } = await readShot();
  const file = { id: mediaId, request_id: crypto.randomUUID(), work_id: work.id };
  await studio.db
    .insertInto('media_files')
    .values({ ...file, content_type: 'audio/wav', byte_size: bytes.length, duration_ms: 5000 })
    .execute();
  const { id: userId } = await studio.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
  await studio.db
    .insertInto('reference_voices')
    .values({
      ...{ request_id: crypto.randomUUID(), work_id: work.id, character_id: id, media_id: mediaId },
      ...{ source: JSON.stringify({ kind: 'takes', jobIds: [] }), created_by: userId },
      ...{ approved_by: userId, approved_at: new Date() },
    })
    .execute();
  return (await me.send('GET', `/api/characters/${id}/reference-voice`)).json<ReferenceVoices>();
}
async function writeEnglish(tone = 'urgent, half whispering', text = '阿栀 turns around slowly.') {
  const latest = await readShot();
  const source = englishSourceOf(latest, {
    ...{ time: latest.scene.time, blocking: latest.segment.blocking },
  });
  const tones = latest.lines.map(({ id }) => ({ lineId: id, tone }));
  return context.me.saveShot(latest, {
    english: { text, sound: 'cloth rustling', tones, source },
  });
}
const film = async (): Promise<{ id: string }> =>
  wait(await context.me.submitVideo(await readShot()), 'succeeded');
const readTimeline = async () =>
  (
    await context.me.send('GET', `/api/episodes/${context.shot.episode.id}/timeline`)
  ).json<EpisodeTimeline>();
const quote = async (options: Partial<SoundOptions> = {}) =>
  context.me.post<SoundQuote>('/api/sounds/quote', {
    scope: { kind: 'segments', ids: [context.shot.segment.id] },
    ...{ fields: false, beds: false, voices: true, ...options },
  });
const becomes = (state: string) =>
  expect.poll(async () => (await quote()).items[0]?.state, { timeout: 40_000 }).toBe(state);
const lastRequest = () => [...context.omni.jobs.values()].at(-1)?.request;
const words = (text: string, atMs: number, eachMs = 200): HeardWord[] =>
  [...text.replace(/[，。？！]/g, '')].map((char, index) => ({
    ...{ text: char, atMs: atMs + index * eachMs },
  }));
/** 成片页写的“还差什么”。 */
async function readGaps() {
  const { cut, timeline } = (
    await context.me.send('GET', `/api/episodes/${context.shot.episode.id}/final`)
  ).json<FinalView>();
  return describeGaps(applyVoices(timeline, cut.voices).shots, cut);
}
/** 再加一个人，在后面说一句。 */
async function addSpeaker(text: string) {
  const { me } = context;
  const latest = await readShot();
  const other = await me.newCharacter(latest.work.id, '陈屿');
  const [line] = latest.lines;
  if (!line) throw new Error('没有台词');
  const second = { ...line, id: crypto.randomUUID(), characterId: other.id, text };
  await me.saveShot(latest, { durationMs: 8000, lines: [line, { ...second, offscreen: true }] });
  await giveVoice(characterId);
  await giveVoice(other.id);
  await writeEnglish();
}
async function revoice() {
  const { fingerprint } = await quote();
  await context.me.post('/api/sounds', {
    scope: { kind: 'segments', ids: [context.shot.segment.id] },
    ...{ fields: false, beds: false, voices: true },
    ...{ requestId: crypto.randomUUID(), fingerprint },
  });
}
/** 一个人一种音高，听得出接成的一条里是谁。 */
const tone = (hertz: number) =>
  makeRecording({
    seconds: (10 * hertz) / 330,
    options: ['-af', `asetrate=${(44_100 * hertz) / 330},aresample=44100`],
  });
/** 每 0.1 秒是谁在说：1 是音高的那个人。 */
async function readWho(mediaId: string): Promise<boolean[]> {
  const samples = await readSamples(context.studio.media.localPath(mediaId), 16_000);
  return Array.from({ length: Math.floor(samples.length / 1600) }, (_, at) => {
    const part = samples.slice(at * 1600, (at + 1) * 1600);
    const crossed = part.filter(
      (one, index) => index > 0 && one >= 0 !== (part[index - 1] ?? 0) >= 0,
    );
    return crossed.length * 5 > 600;
  });
}
async function check(ears: Ears) {
  const { db, media } = context.studio;
  const checks = createVoiceChecks({
    ...{ db, media, signal: new AbortController().signal, openEars: () => ears },
  });
  for (let round = 0; round < 4; round += 1) {
    checks.next();
    await checks.finished();
  }
}
async function setWay(speaking: Segment['speaking'], replaces: Segment['speaking'] = null) {
  const url = `/api/segments/${context.shot.segment.id}/speaking`;
  return context.me.send('POST', url, { body: { speaking, replaces } });
}

test('写齐了就不用配音：画面和声音一次拍出来，照标准音说；核对过放进成片，字幕照听写的时间', async () => {
  const before = await preview();
  expect(before.speaking).toMatchObject({ isUsed: false, own: null, workDefault: 'own' });
  // 两样都拍不了：先说照标准音说还差什么，不叫人去配音。
  expect(before.problems).toEqual([
    '镜头 1 第 1 句说话的人还没有定稿的标准音',
    '镜头 1 还没有英文的拍摄说明',
  ]);
  expect(before.links).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'voice', id: context.shot.work.id }),
      expect.objectContaining({ kind: 'english', id: context.shot.id }),
    ]),
  );
  await giveVoice(characterId);
  await writeEnglish('着急');
  expect((await preview()).problems).toEqual(['镜头 1 台词的语气里有英文以外的字，会被念出来']);
  await writeEnglish();
  const ready = await preview();
  expect(ready).toMatchObject({ problems: [], estimated: false, speaking: { isUsed: true } });
  expect(ready.notes.join()).toContain('不用配音');
  expect(ready.request?.materials.at(-1)).toMatchObject({ kind: 'audio', voice: true });

  await start();
  const video = await film();
  const request = lastRequest();
  expect(request?.voice?.length).toBeGreaterThan(10_000);
  expect(request).toMatchObject({ sourceAudio: null, steps: '50', flowShift: '12' });
  expect(request?.extra).toEqual({ task: 'ref2va', duration: 6, audio_flow_shift: 3 });
  const prompt = request?.prompt ?? '';
  expect(prompt.replace(/<d>.*?<\/d>/g, '')).not.toMatch(/\p{Script=Han}/u);
  expect(prompt).toContain(
    `(S1) says (delivery: urgent, half whispering), using the voice timbre of <Audio 1>, <d>[Chinese] ${TEXT}</d>`,
  );
  expect(prompt).toContain('<Audio 1> is the voice-timbre reference for <Subject 1> (S1)');
  expect(prompt).toContain('cloth rustling');

  // 没有别的声音能放，核对之前也先放着，但是要听一遍。
  await becomes('unchecked');
  const [unchecked] = (await readTimeline()).shots;
  expect(unchecked).toMatchObject({
    voice: 'revoiced',
    picture: { jobId: video.id, revoiced: { verdict: 'unchecked', isNative: true } },
  });
  await stop();
  await check(async () => ({ words: words(TEXT, 1500), alike: 0.75 }));
  await becomes('done');
  const [shot] = (await readTimeline()).shots;
  expect(shot).toMatchObject({ voice: 'revoiced', picture: { revoiced: { verdict: 'ok' } } });
  expect(shot?.lines[0]?.startMs).toBe(1660);
  // 现场声已经在里面，不用补。
  expect((await quote({ fields: true, voices: false })).items[0]?.state).toBe('covered');
  const candidate = async () => (await context.me.shotJobs(context.shot.id)).candidates[0];
  expect(await candidate()).toMatchObject({ expired: false, soundNotes: [] });
  // 配好音也不影响拍好的；换了标准音才标成过期。
  await record(await readShot(), 2);
  expect(await candidate()).toMatchObject({ expired: false });
  await giveVoice(characterId);
  expect((await candidate())?.changes.map(({ what }) => what)).toEqual(['阿栀的标准音换了']);
  expect((await quote()).items[0]?.state).toBe('stale');
});

test('念错了、不像本人：候选上写明，能照标准音再说一遍，不用重新拍画面', async () => {
  await giveVoice(characterId);
  await writeEnglish();
  await start();
  await film();
  await becomes('unchecked');
  await stop();
  await check(async () => ({ words: words('末班车还有', 600), alike: 0.2 }));
  expect((await quote()).items[0]).toMatchObject({ state: 'doubtful', included: true });
  const [candidate] = (await context.me.shotJobs(context.shot.id)).candidates;
  expect(candidate?.soundNotes.join()).toContain('漏了字');
  const { fingerprint } = await quote();
  await start();
  await context.me.post('/api/sounds', {
    scope: { kind: 'segments', ids: [context.shot.segment.id] },
    ...{ fields: false, beds: false, voices: true },
    ...{ requestId: crypto.randomUUID(), fingerprint },
  });
  await expect.poll(() => lastRequest()?.redo?.frames, { timeout: 20_000 }).toBeGreaterThan(100);
  await becomes('unchecked');
  await stop();
  await check(async () => ({ words: words(TEXT, 600), alike: 0.8 }));
  await becomes('done');
  const picture = (await readTimeline()).shots[0]?.picture;
  expect(picture).toMatchObject({ revoiced: { verdict: 'ok' } });
  expect(picture?.kind === 'video' && picture.revoiced?.isNative).toBeFalsy();
});

test('还差东西、又配好了音的，照旧照配音拍并且写明；能指定照配音拍；换了拍法，拍好的不算过期', async () => {
  await record(await readShot(), 2);
  const first = await preview();
  expect(first).toMatchObject({ problems: [], speaking: { isUsed: false } });
  expect(first.notes.join()).toContain('这一次照配音拍。还差：镜头 1 第 1 句');
  await giveVoice(characterId);
  await writeEnglish();
  expect((await preview()).speaking?.isUsed).toBe(true);
  expect((await setWay('dubbed')).json()).toMatchObject({ speaking: 'dubbed' });
  // 旧的页面按旧的样子来换，不悄悄盖掉。
  expect((await setWay(null, 'own')).statusCode).toBe(409);
  expect(await preview()).toMatchObject({
    ...{ problems: [], speaking: { isUsed: false, own: 'dubbed' } },
    request: { materials: expect.arrayContaining([expect.objectContaining({ locked: true })]) },
  });
  await start();
  await film();
  expect(lastRequest()?.extra).toMatchObject({ audio_mode: 'lock_source' });
  await setWay(null, 'dubbed');
  const { candidates } = await context.me.shotJobs(context.shot.id);
  expect(candidates[0]).toMatchObject({ expired: false });
  // 整部作品都照配音拍。
  const url = `/api/works/${context.shot.work.id}`;
  const { version } = (await context.me.send('GET', url)).json();
  await context.me.send('PATCH', url, { body: change(version, { speaking: 'dubbed' }) });
  expect((await preview()).speaking).toMatchObject({ isUsed: false, workDefault: 'dubbed' });
});

test('两个人说话：先照话多的那个人的标准音拍，写明另一个要再说一遍；补齐时不去配音', async () => {
  const { me } = context;
  const latest: Shot = await readShot();
  const [line] = latest.lines;
  if (!line) throw new Error('没有台词');
  const other = await me.newCharacter(latest.work.id, '陈屿');
  const second = { ...line, id: crypto.randomUUID(), characterId: other.id, text: '好。' };
  await me.saveShot(latest, { lines: [line, { ...second, offscreen: true }] });
  await giveVoice(characterId);
  await giveVoice(other.id);
  await writeEnglish();
  expect((await preview()).notes.join()).toContain('先照阿栀的');
  const agent = await connectAgent(context.studio);
  const input = { scope: { kind: 'segments', ids: [context.shot.segment.id] } };
  const seen = await agent.use('quote', input);
  expect(JSON.stringify(seen.data)).not.toContain('"speechLines":2');
  const sent = await agent.use('generate', { ...input, owner_words: '拍吧' });
  const url = `/api/approvals/${sent.data.approvalId}`;
  const approval = (await me.send('GET', url)).json();
  expect(approval.items).toHaveLength(1);
  expect(approval.items[0].warnings.join()).toContain('先照阿栀的');
  await start();
  await me.post(`${url}/approve`, { fingerprint: approval.fingerprint });
  await agent.leave();
  await expect
    .poll(() => lastRequest()?.prompt, { timeout: 20_000 })
    .toContain('voice of their own');
  // 另一个人的还没有照他的标准音说，补上之后接成一条。
  await becomes('none');
  const { fingerprint, items } = await quote();
  expect(items[0]).toMatchObject({ included: true });
  await me.post('/api/sounds', {
    ...{ ...input, fields: false, beds: false, voices: true },
    ...{ requestId: crypto.randomUUID(), fingerprint },
  });
  await becomes('unchecked');
  const picture = (await readTimeline()).shots[0]?.picture;
  expect(picture).toMatchObject({ revoiced: { verdict: 'unchecked' } });
  const { rows } = await context.studio.pool.query(
    'select cardinality(take_ids) as n from revoicings order by id',
  );
  // 凑齐之前是视频自己的，凑齐之后是两个人接成的。
  expect(rows).toEqual([{ n: 1 }, { n: 2 }]);
});

test('两个人说话，前一个人说得比估的慢：请后一个人照真的时候开口，接起来一个字不少；凑齐之前先放视频自己的声音', async () => {
  const SECOND = '你怎么现在才来？';
  await addSpeaker(SECOND);
  const { state } = context.omni;
  state.replaceSound = await tone(330);
  await start();
  const video = await film();
  await becomes('none');
  // 还没有核对，也没有别的声音能放：放视频自己的，写明要去重说，不是去配音。
  const first = (await readTimeline()).shots[0];
  expect(first).toMatchObject({
    voice: 'revoiced',
    picture: { jobId: video.id, revoiced: { isNative: true, isPartial: true } },
  });
  expect(first?.picture).toMatchObject({ soundId: expect.any(String) });
  const gaps = await readGaps();
  expect(gaps).toContain('1 个镜头里还有人没有照自己的标准音说，不用配音，去照角色的声音重说');
  expect(gaps).not.toContain('还没有配音');
  expect((await quote()).items[0]).toMatchObject({ isPartial: true, isPlaying: true });

  // 估的是 3.8 秒左右说完，真的说到 4.6 秒，后一个人 4.96 秒才开口。
  await stop();
  await check(async () => ({
    ...{ words: [...words(TEXT, 140, 385), ...words(SECOND, 4800)], alike: 0.8 },
  }));
  state.replaceSound = await tone(880);
  await start();
  await revoice();
  await becomes('unchecked');
  const { rows } = await context.studio.pool.query(
    "select input #> '{voice,lines}' as lines from jobs where kind = 'sound'",
  );
  const [slow, late] = rows[0].lines;
  expect(slow.endMs).toBeGreaterThan(4500);
  expect(late.startMs).toBe(4960);
  await stop();
  await check(async () => ({
    ...{ words: [...words(TEXT, 140, 385), ...words(SECOND, 4800)], alike: 0.8 },
  }));
  expect((await quote()).items[0]).toMatchObject({ state: 'done', problem: '' });
  expect(await readGaps()).not.toContain('标准音说');
  const { picture } = (await readTimeline()).shots[0] ?? {};
  const who = await readWho((picture?.kind === 'video' && picture.soundId) || '');
  // 前一个人说完之前都是他的声音。
  expect(who.slice(0, 45)).not.toContain(true);
  expect(who.slice(50, 60)).not.toContain(false);
});

test('重说的开口太早，前一个人还没有说完：标成有问题，不算核对过，再说一遍就是', async () => {
  const SECOND = '你怎么现在才来？';
  await addSpeaker(SECOND);
  await start();
  await film();
  await stop();
  const native = [...words(TEXT, 140, 385), ...words(SECOND, 4800)];
  await check(async () => ({ words: native, alike: 0.8 }));
  await start();
  await revoice();
  await becomes('unchecked');
  await stop();
  await check(async () => ({
    ...{ words: [...words(TEXT, 100, 200), ...words(SECOND, 3400)], alike: 0.8 },
  }));
  const [item] = (await quote()).items;
  expect(item).toMatchObject({ state: 'doubtful', included: true, isPlaying: true });
  expect(item?.problem).toBe('镜头 1 第 1 句还没有说完，后一个人就开口了，接起来会少半截');
  expect(await readGaps()).toContain('核对没有过或者没有核对，请听一遍');
  // 前一个人说得没有错，只重做开口太早的那个，这次照真的时候开口。
  await start();
  await revoice();
  await expect
    .poll(
      async () =>
        (await context.studio.pool.query('select from heard_voices where sound_id is not null'))
          .rowCount,
      { timeout: 40_000 },
    )
    .toBe(3);
  const { rows } = await context.studio.pool.query(
    "select speaker_id, input #>> '{voice,lines,1,startMs}' as start from jobs where kind = 'sound' order by id",
  );
  const late = { speaker_id: rows[0].speaker_id, start: '4960' };
  expect(rows).toEqual([late, late]);
  expect(late.speaker_id).not.toBe(characterId);
  await stop();
  await check(async () => ({ words: native, alike: 0.8 }));
  expect((await quote()).items[0]).toMatchObject({ state: 'done', problem: '' });
});

test.for([
  ['没有选定过：时间变了就重新接一条，不少话', false],
  ['主人已经听过选定：他听的那一条留着', true],
] as const)('先没有听写的模型，后来补着核对，%s', async ([, isKept]) => {
  const SECOND = '你怎么现在才来？';
  await addSpeaker(SECOND);
  const { state } = context.omni;
  state.replaceSound = await tone(330);
  await start();
  const video = await film();
  await becomes('none');
  state.replaceSound = await tone(880);
  await revoice();
  await becomes('unchecked');
  await stop();
  const readPicture = async () => {
    const { picture } = (await readTimeline()).shots[0] ?? {};
    if (picture?.kind !== 'video') throw new Error('没有视频');
    return picture;
  };
  const before = (await readPicture()).revoiced?.soundId ?? '';
  // 照估的时间换人，前一个人真的说到 4.6 秒。
  expect((await readWho(before)).slice(38, 45)).toContain(true);
  if (isKept) {
    const url = `/api/episodes/${context.shot.episode.id}`;
    const { cut } = (await context.me.send('GET', `${url}/final`)).json<FinalView>();
    const voices = [{ jobId: video.id, use: 'revoiced', soundId: before, lines: [] }];
    const saved = await context.me.send('PATCH', `${url}/final-cut`, {
      body: change(cut.version, { voices }),
    });
    expect(saved.statusCode, saved.body).toBe(200);
  }
  await check(async () => ({
    ...{ words: [...words(TEXT, 140, 385), ...words(SECOND, 4800)], alike: 0.8 },
  }));
  expect((await quote()).items[0]).toMatchObject({ state: 'done', isPlaying: true });
  const { soundId } = await readPicture();
  if (isKept) return expect(soundId).toBe(before);
  expect(soundId).not.toBe(before);
  const who = await readWho(soundId ?? '');
  expect(who.slice(0, 45)).not.toContain(true);
  expect(who.slice(50, 60)).not.toContain(false);
});

test('以前配过音的，照标准音拍好之后没有核对过：先放以前的配音，写明和嘴形对不上', async () => {
  await record(await readShot(), 2);
  await giveVoice(characterId);
  await writeEnglish();
  await start();
  await film();
  await becomes('unchecked');
  expect((await readTimeline()).shots[0]?.voice).toBe('files');
  expect(await readGaps()).toContain('先放以前的配音，和嘴形对不上，请听一遍');
  expect((await quote()).items[0]?.isPlaying).toBeUndefined();
});

test('照标准音拍的也用得上语气：agent 只改语气时照实说会过期；拍失败了，画布上写明', async () => {
  const agent = await connectAgent(context.studio);
  await giveVoice(characterId);
  await writeEnglish();
  const readProgress = async () =>
    (
      await context.me.send('GET', `/api/episodes/${context.shot.episode.id}/canvas`)
    ).json<EpisodeCanvas>().progress.shots[0];
  await start();
  context.omni.next('create', () => ({ status: 400, body: { detail: 'secret-in-message' } }));
  await wait(await context.me.submitVideo(await readShot()), 'failed');
  expect((await readProgress())?.failure).toMatchObject({ kind: 'video' });
  await film();
  const change = async (tone: string) => {
    const { version, lines } = await readShot();
    const tones = lines.map(({ id }) => ({ lineId: id, tone }));
    return (
      await agent.use('edit_shot', {
        shotId: context.shot.id,
        version,
        english: { sound: 'cloth rustling', tones },
      })
    ).text;
  };
  expect(await change('calm')).toContain('照标准音拍的，声音和语气是拍的时候用的');
  const [candidate] = (await context.me.shotJobs(context.shot.id)).candidates;
  expect(candidate).toMatchObject({ expired: true });
  await agent.leave();
});
