import type { Database } from '@green-fruit/db';
import { type NewShotJob, readPendingVideos } from '@green-fruit/jobs';
import {
  filmedFrames,
  filmedSeconds,
  isEnglishProblem,
  isPrevizProblem,
  MINIMAX,
  modeOf,
  openingOf,
  type PreparedVideo,
  previzOf,
  type SegmentSnapshot,
  type SpeechInput,
  speechModelOf,
  usageOf,
  type VideoInput,
  videoModelId,
  videoModelOf,
  voiceInputOf,
  withoutEnglish,
} from '@green-fruit/models';
import { readMinimaxAccess } from '@green-fruit/models/minimax';
import { checkVideoModel, type ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  isAutoDelivery,
  type LineSpeech,
  type OpeningPreview,
  type RequestMaterial,
  type SegmentPreview,
  type SegmentReference,
  type Shot,
  seconds,
  VIDEO_MODES,
  type VideoOffer,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { anyOf } from './any-of.ts';
import { fingerprintOf } from './freshness.ts';
import { planPictures } from './scene-pictures.ts';
import {
  type OpeningPlan,
  type SegmentContent,
  type SpokenPlan,
  snapshotToFilm,
} from './segments.ts';
import { readLineTakes, toSpokenLine } from './takes.ts';
import { describeMode } from './video-models.ts';
import { findVoice, voiceProblem } from './voices.ts';

export interface VideoQuote {
  preview: SegmentPreview;
  /** 镜头本身还没填好的地方。 */
  unfilled: string[];
  /** 还缺能用的配音。 */
  unspoken: string[];
  /** 能提交时才有。 */
  job: {
    input: Omit<VideoInput, 'scenario'>;
    shot: Pick<Shot, 'id' | 'number'>;
    /** 用哪个供应商的密钥。模拟的为 null。 */
    providerId: string | null;
    /** 报价时看过的真实任务，见 readPendingVideos 的 seen。 */
    seenIds: string[];
  } | null;
}

/**
 * 按现在已保存的内容，算出会发什么、要多少钱、还缺什么。
 *
 * 报价的指纹由要提交的全部内容和价格算出。界面提交时带回来，和重新算的对不上，
 * 说明看过报价之后内容或价格又变了，就不提交。
 */
export async function quoteVideo(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  content: SegmentContent,
): Promise<VideoQuote> {
  const { simulated } = content.videoModel;
  return assembleQuote(runtime, content, {
    access: await checkVideoModel(db, runtime, content.videoModel),
    pending: simulated ? NOTHING_PENDING : await readPending(db, content.id),
    openingChanges: await readOpeningChanges(db, runtime, [content]),
  });
}

/**
 * 这几段会用到的开场图，选了之后变了什么，按镜头。舞台要一场一场地看，所以只看真的要从开场图开始拍的那几场；别的地方只想知道
 * 做到了哪一步，不用读它。
 */
export async function readOpeningChanges(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  contents: Iterable<Pick<SegmentContent, 'sceneId' | 'opening'>>,
): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const sceneIds = new Set(
    [...contents].flatMap(({ sceneId, opening }) => (opening?.isUsed ? sceneId : [])),
  );
  for (const sceneId of sceneIds) {
    const { view } = await planPictures(db, runtime, sceneId);
    for (const { shotId, changes } of view.openings) found.set(shotId, changes);
  }
  return found;
}

/** 只计算，不查数据库，所以一次看很多段时可以反复用。 */
export function assembleQuote(
  runtime: ModelRuntime,
  {
    videoModel,
    modelChoice,
    videoMode,
    shots,
    location,
    looks,
    ready: approved,
    problems,
    notes,
    links,
    takes,
    speaking,
    opening,
    ...content
  }: SegmentContent,
  {
    access,
    pending = NOTHING_PENDING,
    openingChanges,
  }: {
    /** 这个模型现在能不能用。 */
    access: Awaited<ReturnType<typeof checkVideoModel>>;
    /** 同一段里还没有结果的真实任务。只影响指纹和提醒，不影响能不能生成。 */
    pending?: Pending;
    /** 见 readOpeningChanges。只影响指纹和提醒，不给的当作没有变。 */
    openingChanges?: ReadonlyMap<string, string[]>;
  },
): VideoQuote {
  const { label: modelLabel, simulated } = videoModel;
  const { isUsed: isSpoken, isStuck } = speaking;
  const written = snapshotToFilm({ ...content, speaking, opening });
  const isOpened = opening?.isUsed === true;
  const changes = (isOpened && openingChanges?.get(opening.shotId)) || [];
  // 照标准音说的不用配音；两样都拍不了时，先说照标准音说还差什么。
  const speechProblems = isSpoken || isStuck || isOpened ? [] : content.speechProblems;
  const { stuck } = speaking;
  const lineCount = shots.reduce((sum, { lines }) => sum + lines.length, 0);
  // 不看英文的模型，英文改了也不影响报价和做出来的。
  const snapshot = videoModel.readsEnglish ? written : withoutEnglish(written);
  const usual = modeOf(videoModel, videoMode);
  const model = {
    shots: shots.map(({ id, number, durationMs }) => ({ id, number, durationMs })),
    videoModel: videoModelId(videoModel),
    modelChoice: { ...modelChoice, usualMode: usual.mode },
    modelLabel,
    readsEnglish: videoModel.readsEnglish === true,
    references: describeReferences({ snapshot, location, looks }),
    speaking:
      videoModel.speaks && lineCount > 0
        ? {
            ...{ own: speaking.own, workDefault: speaking.workDefault, isUsed: isSpoken },
            missing: speaking.missing.map(({ text }) => text),
          }
        : null,
    opening: opening && describeOpening(opening, changes),
  };
  const [shot] = shots;
  if (!approved || !shot) {
    return {
      unfilled: [...problems, ...stuck],
      unspoken: speechProblems,
      job: null,
      preview: {
        request: null,
        ...model,
        problems: [...problems, ...stuck],
        notes,
        links,
        replacements: [],
        estimated: false,
        quote: null,
        pending: NOTHING_PENDING.summary,
        simulatedSpeech: false,
        unrecorded: [],
        inEnglish: [],
        silentWithoutVoice: false,
        quietSpeech: false,
        offers: [],
      },
    };
  }

  const inUse = (isSpoken || isOpened ? [] : [...takes.values()]).flatMap(({ current }) =>
    current && !current.expired ? [current] : [],
  );
  const hasSimulated = !simulated && inUse.some((take) => take.simulated);
  // 模拟的提示音不能留在视频里，也听不出音色。
  const { withoutVoice } = videoModel;
  const withoutSpeech = hasSimulated && withoutVoice !== 'sent';
  const isMixed = withoutSpeech && inUse.some((take) => !take.simulated);
  const unrecorded = shots.flatMap(({ id, number, lines }) =>
    lines.flatMap((line) => {
      const current = takes.get(line.id)?.current;
      return isMixed && current?.simulated
        ? [{ shotId: id, shotNumber: number, text: line.text }]
        : [];
    }),
  );
  const { ownSound, ...made } = videoModel.prepare(snapshot, { withoutSpeech });
  // 从开场图开始拍的，两边都会说英文还差什么，只说一遍。
  const prepared = { ...made, problems: made.problems.filter((one) => !stuck.includes(one)) };
  const { prompt, durationSeconds, materials } = prepared.request;
  const imageIds = materials.flatMap((one) => (one.kind === 'image' ? [one.mediaId] : []));
  const input = {
    snapshot,
    request: {
      prompt,
      durationSeconds,
      aspectRatio: snapshot.aspectRatio,
      imageIds,
      ...previzOf(materials),
      ...openingOf(materials),
      ...describeAudio(materials),
      ...(isSpoken ? voiceInputOf(snapshot) : {}),
    },
  };
  const allProblems = [
    ...prepared.problems,
    ...stuck,
    ...speechProblems,
    ...('problem' in access ? [access.problem] : []),
  ];
  // 称呼和别名只影响提示词，提示词已经算在里面。只改了别名、提示词没有变时，报价仍然有效。
  const { names, ...filmed } = snapshot;
  const offers = [usual, ...videoModel.modes.filter((mode) => mode !== usual)].map((spec) => {
    const cents = spec.cents(usageOf(durationSeconds, materials));
    const { model: name } = videoModel;
    return {
      ...describeMode(spec, runtime),
      cents,
      // 别的页面又提交过时，旧报价不能再用，不管那一个做完没有。
      fingerprint: fingerprintOf([
        ...[name, simulated, spec.mode, filmed, input.request, cents],
        pending.seen,
        // 看报价的时候没有说对不上，后来舞台又改过的，要再看一次。
        ...(changes.length > 0 ? [changes] : []),
      ]),
    };
  });
  const [{ mode, cents, fingerprint }] = offers as [VideoOffer];
  const isReady = allProblems.length === 0;
  return {
    unfilled: [...prepared.problems, ...stuck],
    unspoken: speechProblems,
    job:
      'providerId' in access && isReady
        ? { input, shot, providerId: access.providerId, seenIds: pending.seen }
        : null,
    preview: {
      ...prepared,
      problems: allProblems,
      links: [
        ...links,
        ...prepared.problems
          .filter(isPrevizProblem)
          .map((text) => ({ text, kind: 'previz' as const, id: shot.id })),
        ...(isOpened ? prepared.problems : [])
          .filter(isEnglishProblem)
          .map((text) => ({ text, kind: 'english' as const, id: shot.id })),
      ],
      ...model,
      notes: [
        ...notes,
        ...(opening ? noteOpening(opening, changes, content.snapshot) : []),
        ...describeSpeaking(speaking, snapshot, videoModel.speaks === true && lineCount > 0),
        ...(withoutSpeech && !isMixed ? [NOT_SENT[withoutVoice]] : []),
        ...describeOwnSound(ownSound),
        ...(simulated && input.request.previzId ? [NOT_FOLLOWED] : []),
        ...prepared.notes,
      ],
      estimated:
        !isSpoken &&
        !isStuck &&
        !isOpened &&
        snapshot.shots.some((one) => one.lines.some((line) => line.speech === null)),
      quote: isReady ? { mode, cents, fingerprint, simulated } : null,
      pending: pending.summary,
      simulatedSpeech: hasSimulated && !withoutSpeech,
      unrecorded,
      silentWithoutVoice: withoutVoice === 'silent',
      quietSpeech: inUse.some((take) => take.quiet),
      offers: isReady ? offers : [],
    },
  };
}

// ---- 从开场图开始拍 ----

const describeOpening = (
  { people, ...opening }: OpeningPlan,
  changes: string[],
): OpeningPreview => ({ ...opening, changes });

const FROM_OPENING = '从开场图第 ';
const OLD_WAY = '。这一次照老办法拍';
const UNTRIED = '竖屏的还没有在真的机器上试过从开场图开始拍，先拍一条看看';
const OUTDATED = '开场图对不上现在的样子了：';
const REDRAW = '。照样会从它开始拍；不对的话，先到舞台再出一张';
/** 试拍的几条，帧数和用的时间差不多在一条直线上：107 帧 163 秒，158 帧 286 秒。 */
const filmingMinutes = (frames: number) => Math.max(1, Math.round((frames * 2.4 - 94) / 60));

/** 这一条从哪张图开始、带什么、拍多长。用不上的写明为什么。 */
function noteOpening(
  { isUsed, why, number, plate }: OpeningPlan,
  changes: readonly string[],
  { shots, aspectRatio, previz }: SegmentSnapshot,
): string[] {
  if (!isUsed) return why ? [`${why}${OLD_WAY}`] : [];
  const durationMs = shots[0]?.durationMs ?? 0;
  const length = filmedSeconds(durationMs);
  const { frames, seconds: made } = filmedFrames(length);
  return [
    `${FROM_OPENING}${number} 张开始拍：第一帧就是它，人和地方都照它的样子，定稿的角色图不带，${plate.isSent ? '同一处的空景一起带着' : '空景也不带'}。会拍出 ${seconds(made * 1000)} 秒，成片先用前面的 ${seconds(durationMs)} 秒；中途自己换了机位、结尾跳回空景的，在成片页裁掉。大约要 ${filmingMinutes(frames)} 分钟，照试拍的那台机器估的`,
    ...(changes.length > 0 ? [`${OUTDATED}${changes.join('、')}${REDRAW}`] : []),
    ...(aspectRatio === '9:16' ? [UNTRIED] : []),
    ...(previz ? ['从开场图开始拍的不带白模。想照白模拍，请改成照老办法拍'] : []),
  ];
}
/** 开场图对不上了，选好了却用不上，或者这种画幅没有试过。一次做很多个、提出来等批准时也要写明。 */
export const isOpeningWarning = (note: string) =>
  note.startsWith(OUTDATED) || note.endsWith(OLD_WAY) || note === UNTRIED;

/** 给 agent 看的：它平常不能画开场图，也不能从它开始拍，所以劝人这样做的几句都去掉，变了什么照样说。 */
export const withoutOpeningAdvice = (notes: readonly string[]): string[] =>
  notes.flatMap((note) =>
    note.endsWith(OLD_WAY)
      ? []
      : note.startsWith(OUTDATED)
        ? (note.split(REDRAW)[0] ?? note)
        : note,
  );

/** 不收提示音的模型，配音只有提示音时会怎样。 */
const NOT_SENT = {
  spoken:
    '配音只是模拟的提示音，这次不发给模型。台词由它自己念，不是角色的音色；整集预演里仍然是提示音',
  silent:
    '配音只是模拟的提示音，这次不发给模型。做出来的没有声音，也没有环境声，人物可能不开口；要对口型，请先配好真的声音或者上传录音',
};
/** 总要锁一条声音的模型，没有台词时锁的是静音。写齐了英文的才不锁。 */
const SILENT_SHOT = '没有台词，做出来的视频没有声音，雨声、脚步声这样的环境声也没有';
const HEARD_SHOT =
  '没有台词，会照英文的拍摄说明拍出动作声和环境声，不要人声和音乐。提示词全部用英文，人物、地点和画风只看参考图';
const describeOwnSound = (sound: PreparedVideo['ownSound']): string[] =>
  !sound
    ? []
    : sound.isHeard
      ? [HEARD_SHOT]
      : [`${SILENT_SHOT}。要拍出声音，还差：${sound.missing.join('；')}`];
/** 有台词的会怎么拍，提交之前写明。 */
const OWN_WAY = '不用配音：台词照标准音说，画面和声音一次拍出来，每句多长按字数估';
const STILL_DUBBED = '还不能照标准音说，这一次照配音拍。还差：';
function describeSpeaking(
  { isUsed, isStuck, own, workDefault, missing }: SpokenPlan,
  { voice, shots, characters }: SegmentSnapshot,
  canSpeak: boolean,
): string[] {
  if (!canSpeak || isStuck) return [];
  if (!isUsed) {
    return (own ?? workDefault) === 'own' && missing.length > 0
      ? [`${STILL_DUBBED}${missing.map(({ text }) => text).join('；')}`]
      : [];
  }
  const speakers = new Set(shots.flatMap(({ lines }) => lines.map((line) => line.characterId)));
  const name = characters.find(({ characterId }) => characterId === voice?.characterId)?.name ?? '';
  return [
    speakers.size === 1
      ? OWN_WAY
      : `${OWN_WAY}。这一段有 ${speakers.size} 个人说话，一次只能带一个人的标准音，先照${name}的；别人的声音拍好之后要在成片页的“声音”里再照各自的重说一遍`,
  ];
}

/** 模拟的只看得出流程走得通。 */
const NOT_FOLLOWED = '用的是模拟的模型，画面不会照着白模动，换成真的才会';
/** 做出来的声音是什么样，单个生成和补齐都要写明。 */
export const isSoundNote = (note: string) =>
  note === HEARD_SHOT ||
  note.startsWith(OWN_WAY) ||
  note.startsWith(STILL_DUBBED) ||
  note.startsWith(SILENT_SHOT) ||
  Object.values(NOT_SENT).includes(note);

/** 声音怎么发。voices 和 locked 只有用得到时才写，别的模型的报价不会因此变。 */
function describeAudio(materials: readonly RequestMaterial[]) {
  const audios = materials.flatMap((one) => (one.kind === 'audio' ? [one] : []));
  const voices = audios.flatMap(({ clips }) => (clips ? [clips] : []));
  return {
    audio: audios.length > 0,
    ...(voices.length > 0 ? { voices } : {}),
    ...(audios.some(({ locked }) => locked) ? { locked: true as const } : {}),
    ...(audios.some(({ silent }) => silent) ? { silent: true as const } : {}),
  };
}

/** 会用到的定稿。只在画外说话的人没有造型，不列。 */
function describeReferences({
  snapshot,
  location,
  looks,
}: Pick<SegmentContent, 'snapshot' | 'location' | 'looks'>): SegmentReference[] {
  const people = snapshot.characters.flatMap(({ characterId, name, look }) => {
    const origin = looks.get(characterId);
    return look && origin ? [{ kind: 'look' as const, characterName: name, look, origin }] : [];
  });
  return [
    ...people,
    { kind: 'location' as const, characterName: '', look: snapshot.location, origin: location },
  ].map(({ kind, characterName, look: { name, images }, origin }) => ({
    kind,
    id: origin.ownerId,
    characterName,
    name,
    number: origin.number,
    images,
  }));
}

export interface Pending {
  seen: string[];
  summary: SegmentPreview['pending'];
}
const NOTHING_PENDING: Pending = {
  seen: [],
  summary: { count: 0, modes: [], paid: 0, free: { count: 0, paid: 0 } },
};

/** 同一段里已经花了钱、或者以后可能花钱的真实任务。批量可能要等几天，容易忘记已经交过一次。 */
async function readPending(db: Kysely<Database>, segmentId: string): Promise<Pending> {
  return summarizePending(await readPendingVideos(db, segmentId));
}

const isFree = (row: Pick<NewShotJob['model'], 'model' | 'simulated'>) =>
  videoModelOf(row)?.free === true;

export const summarizePending = ({
  waiting,
  paid,
  seen,
}: Awaited<ReturnType<typeof readPendingVideos>>): Pending => ({
  seen,
  summary: {
    count: waiting.length,
    modes: VIDEO_MODES.filter((mode) => waiting.some((row) => row.video_mode === mode)),
    paid: paid.length,
    free: { count: waiting.filter(isFree).length, paid: paid.filter(isFree).length },
  },
});

export interface SpeechQuote extends LineSpeech {
  /** 能生成时才有。 */
  job: SpeechJobBase | null;
}
type SpeechJobBase = Omit<NewShotJob, 'input'> & {
  input: Omit<SpeechInput, 'scenario'>;
};

/** 一个镜头每句台词的配音：现在用哪一次，重新生成要多少钱，为什么不能生成。 */
export const quoteSpeech = (
  db: Kysely<Database>,
  runtime: ModelRuntime,
  shot: Shot,
): Promise<SpeechQuote[]> => quoteLines(db, runtime, shot.work.id, [shot]);

/** 几个镜头的全部台词，按先后。不管几个镜头，查询的次数都一样。 */
export async function quoteLines(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  workId: string,
  shots: readonly Pick<Shot, 'id' | 'number' | 'lines'>[],
): Promise<SpeechQuote[]> {
  if (shots.every((shot) => shot.lines.length === 0)) return [];
  const characters = await db
    .selectFrom('characters')
    .select(['id', 'name', 'voice_id', 'delivery'])
    .where('work_id', '=', workId)
    .execute();
  const characterOf = new Map(characters.map((character) => [character.id, character]));
  const lines = shots.flatMap((shot) =>
    shot.lines.map((line) => {
      const character = characterOf.get(line.characterId);
      return { ...toSpokenLine(line, character), ...{ shot, name: character?.name ?? '' } };
    }),
  );
  const access = await readMinimaxAccess(db, runtime);
  const takes = await readLineTakes(db, lines);
  const pending = await db
    .selectFrom('jobs')
    .select('line_id')
    .where('line_id', '=', anyOf(lines.map(({ id }) => id)))
    .where('status', 'in', ['queued', 'submitting', 'unknown', 'downloading', 'download_failed'])
    .execute();
  const pendingIds = new Set(pending.map((job) => job.line_id));

  return lines.map(({ id, text, name, voiceId, characterId, shot, delivery }) => {
    const model = speechModelOf(voiceId, access.site);
    const characterCount = model.characters(text, delivery.sounds);
    const cents = model.cents(characterCount);
    const voice = findVoice(voiceId);
    const problem = !voiceId
      ? `${name}还没有选音色`
      : !voice
        ? `${name}的音色已经不在列表里，请重新选择`
        : characterCount > model.maxCharacters
          ? '台词太长'
          : voiceProblem(voice, access);
    const { takes: candidates = [], selection = null, current = null } = takes.get(id) ?? {};
    return {
      lineId: id,
      takes: candidates,
      selection,
      currentId: current?.jobId ?? null,
      take: current && !current.expired ? current.result : null,
      pending: pendingIds.has(id),
      cents,
      simulated: model.simulated,
      voice: voice ? { id: voice.id, name: voice.name } : null,
      priceNote: model.site ? MINIMAX[model.site].speechPriceNote : '',
      problem,
      fingerprint: fingerprintOf([
        model.model,
        model.simulated,
        model.site,
        text,
        voiceId,
        cents,
        // 看到的时候最新的是哪一次。别的页面刚配好时，旧页面不会再花一次钱。不能看“现在用的”，
        // 因为选用之后再重做，用的还是原来那次。
        candidates[0]?.jobId ?? null,
        ...(isAutoDelivery(delivery) ? [] : [delivery]),
      ]),
      job:
        voiceId && !problem
          ? {
              item: id,
              model,
              providerId: model.simulated ? null : (access.provider?.id ?? null),
              kind: 'speech',
              segmentId: null,
              shotId: shot.id,
              lineId: id,
              shotNumber: shot.number,
              input: {
                ...{ text, voiceId, characterId },
                ...(model.site ? { site: model.site } : {}),
                ...(isAutoDelivery(delivery) ? {} : { delivery }),
              },
              estimatedCents: cents,
            }
          : null,
    };
  });
}
