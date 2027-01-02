import { setTimeout as sleep } from 'node:timers/promises';
import {
  applyVoices,
  CAPTION_PLACES,
  CAPTION_SIZES,
  carryLyrics,
  chooseField,
  DEFAULT_FRAME_RATE,
  DEFAULT_MUSIC,
  DEFAULT_SONG,
  describeFinal,
  describeGaps,
  describeLength,
  type EpisodeExports,
  EXPORT_KINDS,
  type FinalCut,
  type FinalExport,
  type FinalPlan,
  type FinalSettings,
  type FinalView,
  fieldChoiceOf,
  fillLyrics,
  gapsOf,
  isHeldBack,
  isPlainCut,
  isSong,
  LYRIC_MIN_MS,
  limitTrim,
  lyricsFrom,
  MUSIC_NAME_MAX_LENGTH,
  type Music,
  planFinal,
  playsField,
  playsOwnSound,
  playsVideo,
  type Revoiced,
  type ShotCut,
  SPOKEN_MIN_MS,
  sharingVideo,
  shotCutOf,
  snapTrim,
  suggestTimes,
  TITLE_KINDS,
  TITLE_PLACES,
  TITLES_MAX,
  type TimedMusic,
  type TimelineShot,
  type Title,
  trimLimits,
  type VoiceChoice,
  voiceChoiceOf,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import { idOf } from '../content-id.ts';
import {
  cut,
  describeChanges,
  fromSchema,
  pageOf,
  readTool,
  type Tool,
  type ToolContext,
  writeTool,
} from './tool.ts';

/** 等导出时，隔多久看一次。 */
const CHECK_EVERY_MS = 1000;
/** 导出的历史最多列这么多份。 */
const EXPORTS_SHOWN = 6;
/** 音乐最多列这么多段，新传的在前。 */
const MUSICS_SHOWN = 10;

const seconds = z
  .number()
  .min(0)
  .max(24 * 60 * 60);
const lineTime = z.number().min(0).max(600);
const toMs = (value: number) => Math.round(value * 1000);
const musicSchema = z.strictObject({
  musicId: z.uuid().optional().describe('换成作品里的另一段'),
  file: z
    .string()
    .min(1)
    .optional()
    .describe('主人电脑上的，完整路径，wav、mp3、m4a、flac。他说过才放，要填 owner_words'),
  role: z
    .enum(['song', 'background'])
    .optional()
    .describe('song 是这一集的歌，当主声，镜头自己的声音平常不放；对过歌词的自动填 lyrics'),
  fromSeconds: seconds.optional().describe('音乐的第几秒'),
  atSeconds: seconds.optional().describe('成片的第几秒开始'),
  volume: z.int().min(0).max(100).optional(),
  ducks: z.boolean().optional().describe('有人说话时变小'),
  fadesOut: z.boolean().optional(),
});

export const finalTools: Tool[] = [
  readTool({
    name: 'read_final',
    title: '看成片和导出',
    description:
      '看一集的成片：还差什么，每个镜头多长、能裁多少、放哪里的声音，字幕、音乐，导出过的和正在导出的。改和导出之前先读。等导出填 waitSeconds。',
    input: z.strictObject({
      episodeId: z.uuid(),
      from: fromSchema,
      waitSeconds: z.int().min(0).max(50).default(0),
    }),
    run: async ({ call }, { episodeId, from, waitSeconds }) => {
      const url = `/api/episodes/${episodeId}`;
      const deadline = Date.now() + waitSeconds * 1000;
      let made = await call<EpisodeExports>('GET', `${url}/exports`);
      while (made.exports.some(isActive) && Date.now() < deadline) {
        await sleep(CHECK_EVERY_MS);
        made = await call<EpisodeExports>('GET', `${url}/exports`);
      }
      const {
        cut: saved,
        timeline,
        musics,
        fingerprint,
      } = await call<FinalView>('GET', `${url}/final`);
      if (timeline.shots.length === 0) {
        throw new ApiError(409, 'not_ready', '这一集还没有镜头，先拆剧本或者加镜头');
      }
      const voiced = applyVoices(timeline, saved).shots;
      const { frameRate = DEFAULT_FRAME_RATE } = timeline;
      const plan = planFinal(timeline, saved, musics);
      const placed = new Map(plan.timeline.shots.map((shot) => [shot.shotId, shot] as const));
      const shots = voiced.map((shot, index) => {
        const own = shotCutOf(saved.shots, shot);
        const limits = trimLimits(voiced, index);
        const now = limitTrim(own ?? { headMs: 0, tailMs: 0 }, limits);
        const at = placed.get(shot.shotId) ?? shot;
        const sung = saved.lyrics.filter(({ lineId }) =>
          shot.lines.some((line) => line.sung && line.lineId === lineId),
        );
        const base = {
          shotId: shot.shotId,
          number: shot.number,
          start: at.startMs / 1000,
          length: (at.endMs - at.startMs) / 1000,
          ...(sung.length > 0
            ? {
                sung: sung.map(({ lineId, startMs, endMs, outdated }) => ({
                  ...{ lineId, start: startMs / 1000, end: endMs / 1000 },
                  ...(outdated ? { outdated } : {}),
                })),
              }
            : {}),
        };
        if (shot.picture.kind !== 'video') return { ...base, video: null };
        return {
          ...base,
          jobId: shot.picture.jobId,
          head: now.headMs / 1000,
          tail: now.tailMs / 1000,
          headMax: limits.headMs / 1000,
          tailMax: limits.tailMs / 1000,
          bothMax: limits.totalMs / 1000,
          ...(limits.moreMs > 0 ? { more: limits.moreMs / 1000 } : {}),
          ...(shot.picture.isUploaded ? { imported: true } : {}),
          ownSound: soundOf(shot, own, saved.music),
          ...(shot.picture.fieldId ? { fieldSound: fieldOf(shot, own, saved.music) } : {}),
          ...(shot.hasBed && saved.bedVolume > 0 && !isSong(saved.music) ? { bed: true } : {}),
          ...(shot.lines.some(({ sung: is }) => !is) ? voiceIn(voiced, shot, saved.voices) : {}),
        };
      });
      const page = pageOf(shots, from, 4500);
      const moreMusics = Math.max(0, musics.length - MUSICS_SHOWN);
      const { captions, music, fadesIn, fadesOut, labeled } = saved;
      return {
        text: describeState(voiced, saved, made, {
          ...{ episodeId, next: page.next, moreMusics, plan },
        }),
        data: {
          episodeId,
          workId: timeline.workId,
          title: timeline.label,
          version: saved.version,
          fingerprint,
          seconds: plan.timeline.durationMs / 1000,
          frameRate,
          captions,
          music: music && {
            musicId: music.musicId,
            role: music.role ?? 'background',
            fromSeconds: music.fromMs / 1000,
            atSeconds: (music.atMs ?? 0) / 1000,
            volume: music.volume,
            ducks: music.ducks,
            fadesOut: music.fadesOut,
          },
          musics: musics.slice(0, MUSICS_SHOWN).map(({ id, name, durationMs, phrases }) => ({
            musicId: id,
            name: cut(name, 40),
            seconds: durationMs / 1000,
            ...(phrases ? { timed: true } : {}),
          })),
          ownSoundVolume: saved.ownSoundVolume,
          fieldSoundVolume: saved.fieldSoundVolume,
          bedVolume: saved.bedVolume,
          titles: saved.titles.map(({ kind, place, text, startMs, endMs }) => ({
            ...{ kind, place, text, start: startMs / 1000, end: endMs / 1000 },
          })),
          ...{ fadesIn, fadesOut, labeled },
          shots: page.items,
          next: page.next,
          exports: made.exports.slice(0, EXPORTS_SHOWN).map((one) => ({
            kind: one.kind,
            state: STATES[one.status],
            at: one.createdAt,
            seconds: one.durationMs / 1000,
            ...(isActive(one)
              ? { percent: Math.floor(one.progress * 100), secondsLeft: leftOf(one) }
              : {}),
            ...(one.problem ? { problem: one.problem } : {}),
            ...(one.file && one.changes.length > 0 ? { differsFromNow: one.changes } : {}),
          })),
        },
      };
    },
  }),

  writeTool({
    name: 'edit_final',
    title: '改成片',
    description:
      '改裁切、声音、字幕、音乐、片名和渐变，只填要改的，编号和 version 用 read_final 读到的。裁切对到最近的一帧，上限见 headMax、tailMax、bothMax、more。“AI 生成”只能打开。',
    input: z.strictObject({
      episodeId: z.uuid(),
      version: z.int().positive(),
      shots: z
        .array(
          z.strictObject({
            shotId: z.uuid(),
            jobId: z.uuid(),
            head: seconds.optional().describe('开头裁掉几秒'),
            tail: z.number().min(-600).max(86_400).optional().describe('负的是多放'),
            length: seconds.optional().describe('裁完放几秒，和 tail 填一个'),
            ownSound: z.boolean().optional().describe('视频自己的声音，有台词的叠在配音上'),
            fieldSound: z.boolean().optional().describe('补的现场声'),
            voice: z
              .enum(['auto', 'video', 'files', 'revoiced'])
              .optional()
              .describe(
                '台词的声音：video 视频自己的，revoiced 照标准音重说的，都要主人听过说对；files 配音。同一个视频的一起换',
              ),
            lines: z
              .array(z.strictObject({ lineId: z.uuid(), start: lineTime, end: lineTime }))
              .max(20)
              .optional()
              .describe('voice 是 video 时，在视频的第几秒开口、说完。不填用估的'),
          }),
        )
        .max(200)
        .optional(),
      captions: z
        .strictObject({
          shown: z.boolean().optional(),
          size: z.enum(CAPTION_SIZES).optional(),
          place: z.enum(CAPTION_PLACES).optional(),
        })
        .optional(),
      music: musicSchema.nullable().optional().describe('null 是不要音乐'),
      lyrics: z
        .array(z.strictObject({ lineId: z.uuid(), start: seconds, end: seconds }))
        .max(500)
        .optional()
        .describe('唱的台词在歌的第几秒起止，整份换掉。不用配音'),
      titles: z
        .array(
          z.strictObject({
            kind: z.enum(TITLE_KINDS),
            text: z.string().describe('一行一项；credits 写“作曲：某某”'),
            place: z.enum(TITLE_PLACES),
            ...{ start: seconds, end: seconds },
          }),
        )
        .max(TITLES_MAX)
        .optional()
        .describe('片名和片尾的字，在成片的第几秒起止，整份换掉'),
      ownSoundVolume: z.int().min(0).max(100).optional().describe('视频自己的声音，0 都不放'),
      fieldSoundVolume: z.int().min(0).max(100).optional().describe('补的现场声'),
      bedVolume: z.int().min(0).max(100).optional().describe('地点的环境声'),
      fadesIn: z.boolean().optional().describe('开头从黑渐渐出来'),
      fadesOut: z.boolean().optional(),
      labeled: z.literal(true).optional(),
    }),
    destructive: true,
    run: async (context, { episodeId, version, shots, captions, music, ...others }) => {
      const { lyrics, titles, ...rest } = others;
      const { call } = context;
      const url = `/api/episodes/${episodeId}`;
      const before = await call<FinalView>('GET', `${url}/final`);
      const voices = shots ? withVoices(before, shots, context.quote) : before.cut.voices;
      const written = titles && titlesOf(titles);
      // 文件大，别的都对了再放。
      const added =
        music?.file === undefined ? null : await addMusic(context, before, version, music);
      const musics = added
        ? [
            before.musics.find(({ id }) => id === added.id) ?? { ...added, phrases: null },
            ...before.musics.filter(({ id }) => id !== added.id),
          ]
        : before.musics;
      const given = added ? { ...music, musicId: added.id } : music;
      const chosen = given === undefined ? before.cut.music : musicOf({ ...before, musics }, given);
      const timed = lyrics || given?.role !== 'song' ? null : timesOf(before, musics, chosen);
      const sung = lyrics ? lyricsOf(before, lyrics) : timed?.lyrics;
      const sound = { voices, music: chosen, lyrics: sung ?? before.cut.lyrics };
      if (sung && sung.length > 0 && !isSong(sound.music)) {
        const message = '唱的台词要先有歌：把 music 的 role 写成 song';
        throw new ApiError(400, 'invalid_input', message);
      }
      const trims = shots && withTrims(before, sound, shots);
      const wanted: Partial<FinalSettings> = {
        ...(trims ? { shots: trims } : {}),
        ...(voices === before.cut.voices ? {} : { voices }),
        ...(captions ? { captions: { ...before.cut.captions, ...defined(captions) } } : {}),
        ...(given === undefined ? {} : { music: sound.music }),
        ...(sung ? { lyrics: sung } : {}),
        ...(written ? { titles: written } : {}),
        ...defined(rest),
      };
      const plan = planFinal(before.timeline, { ...before.cut, ...wanted }, musics);
      const { durationMs } = plan.timeline;
      if (given && chosen?.atMs && chosen.atMs >= durationMs) {
        const message = `成片只有 ${durationMs / 1000} 秒，atSeconds 要比它小，不然音乐放不出来`;
        throw new ApiError(400, 'invalid_input', message);
      }
      const wordsOf = (settings: FinalSettings) =>
        Object.fromEntries(
          describeFinal(settings, before.timeline, musics).map((one) => [one.label, one.value]),
        );
      const words = wordsOf(before.cut);
      const changes = describeChanges(
        Object.fromEntries(Object.keys(words).map((label) => [label, label])),
        words,
        wordsOf({ ...before.cut, ...wanted }),
      );
      if (changes.length === 0) {
        throw new ApiError(400, 'invalid_input', '本来就是这样，没有要改的');
      }
      const after = await call<FinalCut>('PATCH', `${url}/final-cut`, {
        version,
        saveId: crypto.randomUUID(),
        ...wanted,
      });
      const fields = Object.keys(wanted) as (keyof FinalSettings)[];
      return {
        text: [
          '改好了，主人在成片页放一遍就是导出来的样子。',
          added && '音乐和主人自己上传的一样，他在那里能换、能调。告诉他这段音乐从哪里来。',
          timed?.said,
          isSong(chosen) && !plan.music && '现在歌放不出来，整集没有声音：成片比它开始的时间还短。',
          '要导出，先用 read_final 再读一次。',
        ]
          .filter(Boolean)
          .join(''),
        data: {
          version: after.version,
          ...(timed && timed.notFound.length > 0 ? { notFound: timed.notFound } : {}),
        },
        activity: {
          workId: before.timeline.workId,
          episodeId,
          summary: `改了成片的${changes.map(({ label }) => label).join('、')}${added ? `，放进了你电脑上的“${added.name}”` : ''}`,
          target: { page: 'final', episodeId },
          changes,
          undo: [
            {
              kind: 'final',
              episodeId,
              saveId: after.saveId,
              before: Object.fromEntries(fields.map((field) => [field, before.cut[field]])),
              beforeSaveId: before.cut.saveId,
            },
          ],
        },
      };
    },
  }),

  writeTool({
    name: 'export_final',
    title: '导出成片',
    description:
      '主人看过成片、说可以导出之后才能调用。不花钱。video 是能直接发布的 MP4，pack 是拿到剪映里接着改的素材包。下载、取消和删除由主人在成片页做。',
    input: z.strictObject({
      episodeId: z.uuid(),
      kind: z.enum(EXPORT_KINDS).default('video'),
      fingerprint: z.string().max(100).describe('read_final 读到的，之后又改过就要重新读'),
      withGaps: z.boolean().default(false).describe('要告诉主人的说过了、他说照样导出，才填 true'),
    }),
    needsQuote: true,
    run: async ({ call, activityId }, { episodeId, kind, fingerprint, withGaps }) => {
      const url = `/api/episodes/${episodeId}`;
      const { cut: saved, timeline, musics } = await call<FinalView>('GET', `${url}/final`);
      const { shots } = applyVoices(timeline, saved);
      const gaps = describeGaps(shots, saved, planFinal(timeline, saved, musics));
      if (gaps && !withGaps) {
        const message = `要先告诉主人：${gaps}。他说照样导出，再填 withGaps: true`;
        throw new ApiError(409, 'not_ready', message);
      }
      const { exports } = await call<EpisodeExports>('GET', `${url}/exports`);
      if (exports.some((one) => one.kind === kind && one.changes.length === 0 && one.file)) {
        const message = `已经导出过一样的一份，在${placeOf(episodeId)}。用 show_owner 带主人去`;
        throw new ApiError(409, 'not_ready', message);
      }
      // 用这一步的编号，之后才知道是 agent 开始的，让它停下时好一起取消。
      await call('POST', `${url}/exports`, { requestId: activityId, kind, fingerprint });
      return {
        text: `开始导出了，用 read_final 填 waitSeconds 等结果。做好之后在${placeOf(episodeId)}。到时告诉主人，用 show_owner 带他去。`,
        activity: {
          workId: timeline.workId,
          episodeId,
          summary: `开始导出${NAMES[kind]}${gaps ? `，你说照样导出：${gaps}` : ''}`,
          target: { page: 'final', episodeId },
        },
      };
    },
  }),
];

/** 导出过的在哪里看。网址是启动时告诉过的那一个。 */
const placeOf = (episodeId: string) =>
  `这一集成片页的“导出”里，点“下载”就能存下来看（studio 的网址后面加 /episodes/${episodeId}/final）`;

const NAMES = { video: '成片（MP4）', pack: '素材包' };
const STATES: Record<FinalExport['status'], string> = {
  queued: '在排队',
  running: '正在导出',
  succeeded: '做好了',
  failed: '没有做成',
  cancelled: '已取消',
};
const isActive = ({ status }: FinalExport) => status === 'queued' || status === 'running';
const leftOf = ({ remainingMs }: FinalExport) =>
  remainingMs === null ? null : Math.round(remainingMs / 1000);

function describeState(
  shots: readonly TimelineShot[],
  saved: FinalCut,
  { exports, workerRunning }: EpisodeExports,
  {
    episodeId,
    next,
    moreMusics,
    plan,
  }: { episodeId: string; next: number | null; moreMusics: number; plan: FinalPlan },
): string {
  const gaps = describeGaps(shots, saved, plan);
  const [latest] = exports;
  const active = exports.some(isActive);
  return [
    next && `镜头没有列完，接着用 from: ${next} 读。`,
    moreMusics > 0 && `音乐还有 ${moreMusics} 段没有列，要用时请主人在成片页选。`,
    active &&
      (workerRunning
        ? '还在导出，看 exports。时间长的先告诉主人还要多久，不用一直等。'
        : '导出在等后台启动，请主人重新启动 studio。'),
    latest?.status === 'failed' && '最近一次导出没有做成，原因见 problem。',
    latest?.status === 'succeeded' &&
      (latest.changes.length === 0
        ? `最近一次导出做好了。告诉主人在哪里看：${placeOf(episodeId)}。再用 show_owner 带他去。`
        : `最近一次导出之后又改过，和现在的不一样：${latest.changes.join('；')}。要新的得再导出一次。`),
    // 小的只是要主人知道，例如画面是模拟的，不能说成还没有做完。
    gapsOf(shots, saved, plan).every(({ isMinor }) => isMinor) && '每个镜头都选好了。',
    gaps && `导出之前要告诉主人：${gaps}。`,
    shots.some((shot) => isHeldBack(shot, saved)) &&
      '像是有人在说话的，请主人听一遍。只是吼叫、哭笑，就用 edit_final 的 ownSound 放出来；真的在说话，要重新生成。',
    shots.some(isUnsure) &&
      '口型可能对不上的，请主人在成片页听一遍。他说视频里说的就是这几句，再用 edit_final 把 voice 改成 video。',
    !saved.labeled && '主人关掉了“AI 生成”的标识，发布时要他自己在平台上声明。',
    '要改用 edit_final。请主人在成片页放一遍，他说可以导出，再用 export_final。',
  ]
    .filter(Boolean)
    .join('');
}

/** 补的现场声现在放不放。 */
const fieldOf = (
  shot: TimelineShot,
  own: ShotCut | undefined,
  music: FinalSettings['music'],
): string =>
  playsField(shot, own, music)
    ? '放着'
    : shot.picture.kind === 'video' &&
        shot.picture.fieldTalks &&
        fieldChoiceOf(shot, own) === undefined
      ? '像是有人说话，没有放，要主人听过再决定'
      : '关掉了';
/** 视频自己的声音现在放不放，能不能由主人选。 */
function soundOf(
  shot: TimelineShot,
  own: ShotCut | undefined,
  music: FinalSettings['music'],
): string {
  const { picture, voice } = shot;
  if (voice === 'revoiced') return '放着重说的，里面已经有现场声';
  if (playsVideo(voice)) return '台词放的就是它，不用另外叠';
  if (picture.kind !== 'video' || !picture.ownSoundId || picture.ambience === 'silent') {
    return '没有';
  }
  if (playsOwnSound(shot, own, music)) return '放着';
  if (isSong(music)) return '有歌，没有放，可以打开';
  if (picture.ambience === 'talking') return '像是有人说话，没有放，要主人听过再决定';
  if (picture.ambience === 'checking') return '还在听里面有没有人说话，先不放';
  return '没有放，可以打开';
}

/** 有视频自己的声音可以选，现在放的却是配音，嘴又不一定对得上。 */
const isUnsure = ({ voice, picture }: TimelineShot) =>
  picture.kind === 'video' &&
  picture.ownSoundId !== null &&
  ['unmatched', 'partial', 'unknown', 'changed'].includes(voice);

/** 台词现在放哪里的声音。认不准的和主人选过的，写明每一句大概在视频的第几秒，改的时候从它开始。 */
function voiceIn(
  shots: readonly TimelineShot[],
  shot: TimelineShot,
  voices: readonly VoiceChoice[],
): object {
  const choice = voiceChoiceOf(voices, shot);
  const revoiced = shot.picture.kind === 'video' ? shot.picture.revoiced : undefined;
  const base = {
    voice: choice?.use ?? 'auto',
    plays: shot.voice === 'revoiced' ? 'revoiced' : playsVideo(shot.voice) ? 'video' : 'files',
    ...(revoiced ? { revoiced: describeRevoiced(revoiced) } : {}),
  };
  if (shot.picture.kind !== 'video' || !(isUnsure(shot) || choice?.use === 'video')) return base;
  const times =
    choice?.use === 'video' ? choice.lines : suggestTimes(sharingVideo(shots, shot.picture.jobId));
  const own = times.filter(({ lineId }) => shot.lines.some((line) => line.lineId === lineId));
  return {
    ...base,
    lines: own.map(({ lineId, startMs, endMs }) => ({
      ...{ lineId, start: startMs / 1000, end: endMs / 1000 },
    })),
  };
}

/** 照标准音重说的那一条核对得怎么样。 */
const VERDICTS = { ok: '核对过', bad: '核对没有过，要主人听', unchecked: '没有核对，要主人听' };
const describeRevoiced = ({ verdict, problems, isOld, isPartial }: Revoiced): string =>
  [
    VERDICTS[verdict],
    ...problems,
    isOld && '照的是以前的标准音',
    isPartial && '还有人没有照自己的标准音说，用 generate 的 sound: revoice 重说，不用配音',
  ]
    .filter(Boolean)
    .join('；');

const defined = <T extends object>(fields: T) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [Key in keyof T]: Exclude<T[Key], undefined>;
  };

interface GivenShot {
  shotId: string;
  jobId: string;
  head?: number | undefined;
  tail?: number | undefined;
  length?: number | undefined;
  ownSound?: boolean | undefined;
  fieldSound?: boolean | undefined;
  voice?: 'auto' | VoiceChoice['use'] | undefined;
  lines?: { lineId: string; start: number; end: number }[] | undefined;
}

/** 有视频、候选也没有换过的那个镜头，和它的位置。 */
function findShot(shots: readonly TimelineShot[], { shotId, jobId }: GivenShot) {
  const index = shots.findIndex((shot) => shot.shotId === shotId);
  const shot = shots[index];
  if (!shot) throw new ApiError(404, 'not_found', `这一集没有镜头 ${shotId}`);
  const where = `镜头 ${shot.number} `;
  const { picture } = shot;
  if (picture.kind !== 'video') {
    throw new ApiError(409, 'not_ready', `${where}还没有视频，不能裁，也不能选声音`);
  }
  if (picture.jobId !== jobId) {
    throw new ApiError(409, 'version_conflict', `${where}用的候选刚换过，先用 read_final 重新读`);
  }
  return { index, shot, picture, where };
}

/** 换台词的声音，没有填的不动。时间不合适的不悄悄改，写明哪里不对。 */
function withVoices(
  { cut: saved, timeline }: Pick<FinalView, 'cut' | 'timeline'>,
  given: readonly GivenShot[],
  words: string,
): VoiceChoice[] {
  let voices = saved.voices;
  for (const one of given) {
    const { voice, lines } = one;
    if (voice === undefined && lines === undefined) continue;
    const { shot, picture, where } = findShot(timeline.shots, one);
    const { jobId } = picture;
    const old = voiceChoiceOf(voices, shot);
    const use = voice ?? old?.use ?? 'auto';
    if (lines && use !== 'video') {
      throw new ApiError(400, 'invalid_input', `${where}填 lines 时，voice 要是 video`);
    }
    const rest = voices.filter((choice) => choice.jobId !== jobId);
    if (use === 'revoiced') {
      const { revoiced } = picture;
      if (!revoiced) {
        throw new ApiError(
          409,
          'not_ready',
          `${where}还没有照标准音重说过，先用 generate 的 sound`,
        );
      }
      // 核对没有过、没有核对的，换上之后就不再提醒了，所以要他说过。
      if (revoiced.verdict !== 'ok' && !/[\p{L}\p{N}]/u.test(words)) {
        const message = `${where}重说的核对没有过或者没有核对，要主人听过说对才能换上。先请他听，再把他的原话填进 owner_words`;
        throw new ApiError(400, 'invalid_input', message);
      }
      const { soundId } = revoiced;
      voices = [...rest, { jobId, use, soundId, lines: [] }];
      const now = applyVoices(timeline, { ...saved, voices }).shots.find(
        ({ shotId }) => shotId === one.shotId,
      );
      if (now?.voice === 'revoiced') continue;
      const message = `${where}重说之后，台词或者时长又改过，接不上。要先重新拍，再重说`;
      throw new ApiError(409, 'not_ready', message);
    }
    if (use !== 'video') {
      voices = use === 'files' ? [...rest, { jobId, use, lines: [] }] : rest;
      continue;
    }
    if (shot.lines.length === 0) {
      throw new ApiError(409, 'not_ready', `${where}没有台词，只要环境声就用 ownSound`);
    }
    if (!picture.ownSoundId) {
      throw new ApiError(409, 'not_ready', `${where}的视频没有自己的声音，或者还没有取出来`);
    }
    const suggested = suggestTimes(sharingVideo(timeline.shots, jobId));
    // 台词改过之后，以前调的就不算了。
    const isSame = suggested.every(
      ({ lineId, text }, index) =>
        old?.lines[index]?.lineId === lineId && old.lines[index]?.text === text,
    );
    const times = (old?.use === 'video' && isSame ? old.lines : suggested).map((line) => {
      const wanted = lines?.find(({ lineId }) => lineId === line.lineId);
      return wanted
        ? { ...line, startMs: exactMs(wanted.start), endMs: exactMs(wanted.end) }
        : line;
    });
    const unknown = lines?.find(({ lineId }) => times.every((line) => line.lineId !== lineId));
    if (unknown) {
      throw new ApiError(404, 'not_found', `${where}的视频里没有这句台词：${unknown.lineId}`);
    }
    const isInOrder = times.every(
      ({ startMs, endMs }, index) =>
        endMs - startMs >= SPOKEN_MIN_MS &&
        startMs >= (times[index - 1]?.endMs ?? 0) &&
        endMs <= picture.videoMs,
    );
    if (!isInOrder) {
      const message = `${where}的台词时间不对：每一句要先开口再说完，后一句在前一句说完之后，都不超过视频的 ${picture.videoMs / 1000} 秒`;
      throw new ApiError(400, 'invalid_input', message);
    }
    voices = [...rest, { jobId, use, lines: times }];
    const now = applyVoices(timeline, { ...saved, voices }).shots.find(
      ({ shotId }) => shotId === one.shotId,
    );
    if (now?.voice !== 'chosen') {
      const message = `${where}改长了，台词又说过了换镜头的地方，视频的声音接不上。先把时长改回去，或者重新生成`;
      throw new ApiError(409, 'not_ready', message);
    }
  }
  return voices;
}
const exactMs = (value: number) => Math.round(value * 1000);

/** 把这几个镜头的裁切换成新的，别的不动。裁得太多的不悄悄收紧，写明最多能裁多少。 */
function withTrims(
  { cut: saved, timeline }: FinalView,
  sound: Pick<FinalSettings, 'voices' | 'lyrics' | 'music'>,
  given: readonly GivenShot[],
): ShotCut[] {
  const { shots } = applyVoices(timeline, sound);
  const { frameRate = DEFAULT_FRAME_RATE } = timeline;
  let cuts = saved.shots;
  for (const one of given) {
    const { shotId, jobId, head, tail, length, ownSound, fieldSound } = one;
    const { index, shot, picture, where } = findShot(shots, one);
    if (ownSound && (playsVideo(shot.voice) || !picture.ownSoundId)) {
      throw new ApiError(
        409,
        'not_ready',
        `${where}的视频${playsVideo(shot.voice) ? '本来就在放自己的声音' : '没有自己的声音'}`,
      );
    }
    const old = shotCutOf(cuts, shot);
    if (tail !== undefined && length !== undefined) {
      throw new ApiError(400, 'invalid_input', `${where}的 tail 和 length 只能填一个`);
    }
    const limits = trimLimits(shots, index);
    const now = limitTrim(old ?? { headMs: 0, tailMs: 0 }, limits);
    const fullMs = shot.endMs - shot.startMs;
    const headMs = head === undefined ? now.headMs : toMs(head);
    const wanted = {
      headMs,
      tailMs:
        length === undefined
          ? tail === undefined
            ? now.tailMs
            : toMs(tail)
          : fullMs - headMs - toMs(length),
    };
    const isTrimmed = [head, tail, length].some((value) => value !== undefined);
    const fits = isTrimmed ? snapTrim(wanted, limits, { fullMs, frameRate }) : now;
    // 对到最近的一帧，最多差半帧；差得更多就是超过了上限。
    const isOver = (['headMs', 'tailMs'] as const).some(
      (edge) => Math.abs(fits[edge] - wanted[edge]) > 1000 / frameRate,
    );
    if (isTrimmed && isOver) {
      const say = (ms: number) => describeLength(ms, frameRate);
      const more =
        limits.moreMs > 0 ? `；结尾最多多放 ${say(limits.moreMs)}` : '，视频后面没有多的';
      const message = `${where}裁得太多会裁到台词或者太短，多放不能超过视频的结尾。开头最多 ${say(limits.headMs)}，结尾最多 ${say(limits.tailMs)}，加起来最多 ${say(limits.totalMs)}${more}`;
      throw new ApiError(400, 'invalid_input', message);
    }
    const plain: ShotCut = {
      ...old,
      ...{ shotId, jobId, ...fits },
      ownSound: ownSound ?? old?.ownSound ?? null,
    };
    const next =
      fieldSound === undefined ? plain : chooseField(shot, plain, fieldSound, sound.music);
    cuts = [
      ...cuts.filter((one) => one.shotId !== shotId || one.jobId !== jobId),
      ...(isPlainCut(next) ? [] : [next]),
    ];
  }
  return cuts;
}

/** 唱的台词，整份换掉。这一集没有的那几句不收，不然写错了也不知道。 */
function lyricsOf(
  { timeline }: FinalView,
  given: readonly { lineId: string; start: number; end: number }[],
): FinalSettings['lyrics'] {
  const own = new Set(timeline.shots.flatMap(({ lines }) => lines.map(({ lineId }) => lineId)));
  return given.map(({ lineId, start, end }) => {
    if (!own.has(lineId)) throw new ApiError(404, 'not_found', `这一集没有这句台词：${lineId}`);
    if (toMs(end) - toMs(start) < LYRIC_MIN_MS) {
      throw new ApiError(400, 'invalid_input', `第 ${start} 秒那一句，唱完要在开口之后`);
    }
    return { lineId, startMs: toMs(start), endMs: toMs(end) };
  });
}

/**
 * 把“音乐”页对好的时间搬到台词上。已经有时间的那几句不动，换了一首歌的全部照新的。没有对过歌词的歌返回怎么办。
 */
function timesOf(
  { cut: saved, timeline }: FinalView,
  musics: readonly TimedMusic[],
  music: FinalSettings['music'],
): { lyrics?: FinalSettings['lyrics']; said: string; notFound: string[] } {
  const lines = timeline.shots.flatMap((shot) => shot.lines);
  const phrases = musics.find(({ id }) => id === music?.musicId)?.phrases;
  if (!phrases) {
    const said =
      '这首歌还没有对过歌词，字幕没有时间。先用 make_music 的 times 对好，再把 role 写成 song 一次；或者自己写 lyrics。';
    const isOther = isSong(saved.music) && saved.music?.musicId !== music?.musicId;
    return {
      said: lines.length > 0 ? said : '',
      notFound: [],
      ...(isOther && saved.lyrics.length > 0 ? { lyrics: carryLyrics(saved.lyrics, []) } : {}),
    };
  }
  const found = lyricsFrom(phrases, lines, music?.fromMs);
  const isSame = isSong(saved.music) && saved.music?.musicId === music?.musicId;
  const lyrics = isSame
    ? fillLyrics(saved.lyrics, found, { keeps: true })
    : carryLyrics(saved.lyrics, found);
  const own = new Set(lines.map(({ lineId }) => lineId));
  const old = lyrics.filter(({ lineId, outdated }) => outdated && own.has(lineId)).length;
  const has = new Set(lyrics.map(({ lineId }) => lineId));
  const notFound = lines.flatMap(({ lineId }) => (has.has(lineId) ? [] : [lineId]));
  return {
    lyrics,
    notFound,
    said: [
      `对好的歌词时间填上了 ${found.length} 句，字幕照它出。`,
      old > 0 &&
        `换过歌，还有 ${old} 句时间是照原来那首的，字幕对不上：read_final 里标着 outdated，改成和歌词一样再来一次，或者重新写 lyrics。`,
      notFound.length > 0 &&
        `还有 ${notFound.length} 句台词在歌词里没有一字不差的，见 notFound：是唱的，改成和歌词一样再来一次，或者自己写 lyrics；是说的，不用管。`,
    ]
      .filter(Boolean)
      .join(''),
  };
}

const titlesOf = (
  given: readonly (Pick<Title, 'kind' | 'text' | 'place'> & { start: number; end: number })[],
): Title[] =>
  given.map(({ start, end, ...rest }) => ({
    ...{ id: crypto.randomUUID(), ...rest },
    ...{ startMs: toMs(start), endMs: toMs(end) },
  }));

/**
 * 把插件读来的那一段存进作品，走网页上传的那个接口，所以之后和主人自己上传的没有两样。编号从内容算出来，同一个文件再交
 * 一次，得到的是已经有的那一段。
 */
async function addMusic(
  { call, file, quote }: ToolContext,
  { cut: saved, timeline }: FinalView,
  version: number,
  { musicId }: z.output<typeof musicSchema>,
): Promise<Music> {
  if (musicId) throw new ApiError(400, 'invalid_input', 'musicId 和 file 只能填一个');
  if (!/[\p{L}\p{N}]/u.test(quote)) {
    const message = '放音乐要主人说过可以。先问他，再把他的原话填进 owner_words';
    throw new ApiError(400, 'invalid_input', message);
  }
  if (saved.version !== version) {
    throw new ApiError(409, 'version_conflict', '这一集的成片刚被别人改过');
  }
  if (!file) {
    const message = '没有收到音乐文件，多半是这个对话里的插件比 studio 旧。请主人新开一个对话再试';
    throw new ApiError(409, 'not_ready', message);
  }
  const { workId } = timeline;
  const name = cut(file.name.replace(/\.[^.]+$/, ''), MUSIC_NAME_MAX_LENGTH - 2).trim() || '音乐';
  const query = new URLSearchParams({ requestId: idOf(`${workId}:${file.sha256}`), name });
  return call<Music>('POST', `/api/works/${workId}/musics?${query}`, file.content);
}

function musicOf(
  { cut: saved, musics }: FinalView,
  given: z.output<typeof musicSchema> | null,
): FinalSettings['music'] {
  if (given === null) return null;
  const { musicId = saved.music?.musicId, file: _, fromSeconds, atSeconds, role, ...rest } = given;
  const music = musics.find(({ id }) => id === musicId);
  if (!music) {
    const message =
      musics.length === 0
        ? '还没有音乐。请主人在成片页上传一段，用 show_owner 带他去；他说用电脑上的哪个文件，就填 file'
        : '没有这段音乐，musicId 从 read_final 的 musics 里选';
    throw new ApiError(409, 'not_ready', message);
  }
  const isSame = musicId === saved.music?.musicId;
  const fromMs =
    fromSeconds === undefined ? (isSame ? (saved.music?.fromMs ?? 0) : 0) : toMs(fromSeconds);
  if (fromMs >= music.durationMs) {
    throw new ApiError(400, 'invalid_input', `这段音乐只有 ${music.durationMs / 1000} 秒`);
  }
  // 当歌和当背景音乐，平常的音量和渐弱都不一样，换的时候从平常的开始。
  const wasSong = isSong(saved.music);
  const song = role === undefined ? wasSong : role === 'song';
  const atMs = atSeconds === undefined ? saved.music?.atMs : toMs(atSeconds);
  return {
    ...(song ? DEFAULT_SONG : DEFAULT_MUSIC),
    ...(song === wasSong ? saved.music : {}),
    ...defined(rest),
    ...{ musicId: music.id, fromMs },
    ...(atMs ? { atMs } : { atMs: undefined }),
  };
}
