import {
  type ContactSheet,
  type Job,
  type Picture,
  type PictureSubmission,
  PLATE_SIDE_LABELS,
  type PlateSide,
  type Proposal,
  peopleCountProblem,
  type ScenePictures,
  type ScenePlate,
  type Stage,
} from '@green-fruit/shared';
import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import type { UndoDraft } from '../undo.ts';
import { TAGGED, type ToolAnswer } from './tool.ts';

/*
 * 空景和开场图，放在报价、提交、看候选和选用的那几个工具里：另开几个放不下。镜头用编号写。
 */

/** 主人定的：平常不画、不用。网页上的留给他自己用。见 ADR 0034 的“后来”。 */
export const NO_OPENINGS =
  '平常禁止画开场图，也禁止从它开始拍：小人贴在背景最前面，没有前后遮挡，画出来的人会坐到车头上、悬在椅子外面，视频锁住这一帧跟着错。主人没有在对话里点名要这几个镜头这样做，就不要做，用人物和地点的定稿图拍；他点名了，先把这个毛病告诉他';
/** 主人以前选过开场图的镜头，agent 照老办法拍，不动他选的。 */
export const skippedOpening = (numbers: string) =>
  `镜头 ${numbers} 选过开场图，这一次不用它，照人物和地点的定稿图拍，不用为它补别的。选的那张留着，主人自己在网页上拍时还会用`;

const urlOf = (sceneId: string) => `/api/scenes/${sceneId}/pictures`;
export type PictureWish = {
  sceneId: string;
  plate?: PlateSide | undefined;
  shots: readonly number[];
  count: number;
  note: string;
  peopleCount?: number | undefined;
};
/** 直接提交时发的，没有请求编号。 */
type PictureOrder = Omit<PictureSubmission, 'requestId'>;
type PictureProposal = NonNullable<Extract<Proposal, { kind: 'submit' }>['pictures']>[number];

/** 报价时看到的：能出哪几样，不能的为什么。 */
export interface PictureQuote {
  name: string;
  problem: string | null;
  data: object;
  /** 收费的，要主人批准。 */
  isPaid: boolean;
  proposal: PictureProposal;
  /** 不收费时直接提交的，带着看到的指纹。 */
  order: PictureOrder;
}
const readBoth = async (call: Call, sceneId: string) => {
  const stage = await call<Stage>('GET', `/api/scenes/${sceneId}/stage`);
  const pictures = await call<ScenePictures>('GET', urlOf(sceneId));
  return { stage, pictures };
};
const requireNumbers = (stage: Stage, numbers: readonly number[]) => {
  const missing = numbers.filter((number) => stage.infos.every((info) => info.number !== number));
  if (missing.length > 0) {
    const known = stage.infos.map(({ number }) => number).join('、') || '一个都没有';
    throw new ApiError(400, 'invalid_input', `这一场没有镜头 ${missing.join('、')}，有：${known}`);
  }
};

export async function quotePictures(
  call: Call,
  { sceneId, plate, shots, count, note, ...wish }: PictureWish,
): Promise<PictureQuote> {
  if (plate && shots.length > 0) {
    throw new ApiError(400, 'invalid_input', '空景和开场图分成两项写：plate 和 shots 只填一样');
  }
  const peopleCount = wish.peopleCount ?? null;
  if (plate && peopleCount !== null) {
    throw new ApiError(400, 'invalid_input', '空景里没有人，不能写人数');
  }
  const { stage, pictures } = await readBoth(call, sceneId);
  const isPaid = !pictures.model?.free;
  const common = { count, note, peopleCount };
  if (plate) {
    const slot = pictures.plates.find(({ side }) => side === plate);
    const item = { kind: 'plate' as const, side: plate };
    return {
      name: `${PLATE_SIDE_LABELS[plate]}的空景`,
      problem: slot?.problem ?? null,
      data: { plate, existing: slot?.candidates.length ?? 0 },
      isPaid,
      proposal: { ...common, sceneId, items: [item] },
      order: { ...common, items: [{ ...item, fingerprint: slot?.fingerprint ?? '' }] },
    };
  }
  requireNumbers(stage, shots);
  // 不写就是还没有出过的全部。写明了的，不能出就说明；没有写明的，跳过不能出的。
  const wanted = pictures.openings.flatMap((opening, index) => {
    const number = stage.infos[index]?.number ?? 0;
    const isWanted = shots.length > 0 ? shots.includes(number) : opening.candidates.length === 0;
    return isWanted ? [{ ...opening, number }] : [];
  });
  const ready = wanted.filter(({ problem }) => problem === null);
  const [stuck] = wanted.filter(({ problem }) => problem !== null);
  const used = shots.length > 0 ? wanted : ready;
  const numbers = used.map(({ number }) => number).join('、');
  for (const { number, people } of used) {
    const wrong = peopleCountProblem(peopleCount, { figures: people.length, note });
    if (wrong) throw new ApiError(400, 'invalid_input', `镜头 ${number}：${wrong}`);
  }
  const problem =
    wanted.length === 0
      ? '每个镜头都出过了，要再出就写明是哪几个镜头'
      : stuck && (shots.length > 0 || ready.length === 0)
        ? `镜头 ${stuck.number}：${stuck.problem}`
        : null;
  return {
    name: numbers ? `镜头 ${numbers} 的开场图` : '开场图',
    problem,
    data: {
      openings: used.map(({ number, people, candidates, plate: behind }) => ({
        ...{ number, people: people.map(({ name }) => name), existing: candidates.length },
        plate: behind?.side,
        // 照站位拍得到，出场里没有写，也会画进去。
        ...(people.some(({ isExtra }) => isExtra)
          ? { notInCast: people.flatMap(({ name, isExtra }) => (isExtra ? name : [])) }
          : {}),
      })),
      ...(stuck && ready.length > 0 && shots.length === 0
        ? { skipped: `镜头 ${stuck.number}：${stuck.problem}` }
        : {}),
    },
    isPaid,
    proposal: {
      ...{ ...common, sceneId },
      items: used.map(({ shotId }) => ({ kind: 'opening', shotId })),
    },
    order: {
      ...common,
      items: used.map(({ shotId, fingerprint }) => ({ kind: 'opening', shotId, fingerprint })),
    },
  };
}

/** 不收费的直接提交，返回建好的任务，先建的在前。 */
export async function submitPictures(
  call: Call,
  { proposal: { sceneId }, order }: PictureQuote,
): Promise<Job[]> {
  const requestId = crypto.randomUUID();
  const { jobs } = await call<ScenePictures>('POST', urlOf(sceneId), { ...order, requestId });
  return jobs.filter((job) => job.requestId === requestId).toReversed();
}

const LISTED_MAX = 6;
/** 最新的几张，加上选中的和指名要看的：图里看得到的，这里都要有 jobId，不然看中了也选不了。 */
const listCandidates = (
  candidates: readonly Picture[],
  chosen: string | null,
  asked: readonly number[] = [],
) =>
  candidates
    .filter(
      ({ jobId, number }, index) =>
        index >= candidates.length - LISTED_MAX || jobId === chosen || asked.includes(number),
    )
    .map(({ jobId, number, note, changes }) => ({
      ...{ number, jobId },
      ...(note ? { note } : {}),
      ...(changes.length > 0 ? { changedSince: changes } : {}),
    }));

/** 一面空景的候选，和照着画的那一张对着看。numbers 是候选的编号。 */
export async function viewPlates(
  call: Call,
  sceneId: string,
  side: PlateSide,
  numbers: readonly number[] | undefined,
): Promise<ToolAnswer> {
  const query = `plate=${side}${numbers ? `&numbers=${numbers.join(',')}` : ''}`;
  const sheet = await call<ContactSheet>('GET', `${urlOf(sceneId)}/contact-sheet?${query}`);
  const pictures = await call<ScenePictures>('GET', urlOf(sceneId));
  return {
    text: [
      `${PLATE_SIDE_LABELS[side]}的空景，从上到下：${sheet.rows.join('；')}。${TAGGED}`,
      ...sheet.notes.map((note) => `${note}。`),
      '看里面有没有留下人，光线和天色是不是这一场要的，地方和照着画的那张是不是同一个；推荐一张并说明理由，主人同意之后用 choose_candidate 的 pictures，填 plate。选好之后，这一场的开场图光线都照它。',
    ].join(''),
    data: {
      plates: pictures.plates
        .filter((one) => one.side === side)
        .map((one) => describePlate(one, numbers)),
    },
    image: { contentType: sheet.contentType, base64: sheet.base64 },
  };
}
const describePlate = (
  { side, current, chosen, candidates, changes }: ScenePlate,
  asked?: readonly number[],
) => ({
  ...{ side, chosen, candidates: listCandidates(candidates, chosen, asked) },
  ...(current?.isLocation ? { using: '地点的定稿图' } : {}),
  ...(changes.length > 0 ? { changedSinceChosen: changes } : {}),
});

/** 站位图和出好的图拼在一起看。numbers 是镜头的编号。 */
export async function viewPictures(
  call: Call,
  sceneId: string,
  numbers: readonly number[] | undefined,
): Promise<ToolAnswer> {
  const { stage, pictures } = await readBoth(call, sceneId);
  if (numbers) requireNumbers(stage, numbers);
  const shown = numbers ?? stage.infos.slice(0, 4).map(({ number }) => number);
  const sheet = await call<ContactSheet>(
    'GET',
    `${urlOf(sceneId)}/contact-sheet?numbers=${shown.join(',')}`,
  );
  const drawn = pictures.plates.filter(({ candidates }) => candidates.length > 0);
  const more = stage.infos.filter(({ number }) => !shown.includes(number));
  return {
    text: [
      `从上到下：${sheet.rows.join('；')}。${TAGGED}`,
      ...sheet.notes.map((note) => `${note}。`),
      '对照站位图看人数、左右、大小、朝向和手，再上下几行对着看，接不接得上；推荐一张并说明理由，主人同意之后用 choose_candidate 的 pictures。',
      more.length > 0 &&
        `还有镜头 ${more.map(({ number }) => number).join('、')}，numbers 写它们再看。`,
      drawn.length > 0 &&
        `空景的候选不在这张图里，再填 plate（${drawn.map(({ side }) => side).join('、')}）看。`,
      pictures.problem && `现在不能出图：${pictures.problem}。`,
    ]
      .filter(Boolean)
      .join(''),
    data: {
      openings: pictures.openings.flatMap(({ candidates, chosen, changes }, index) => {
        const number = stage.infos[index]?.number ?? 0;
        if (!shown.includes(number)) return [];
        return [
          {
            ...{ number, chosen, candidates: listCandidates(candidates, chosen) },
            ...(changes.length > 0 ? { changedSinceChosen: changes } : {}),
          },
        ];
      }),
      plates: pictures.plates.map((one) => describePlate(one)),
    },
    image: { contentType: sheet.contentType, base64: sheet.base64 },
  };
}

export interface PicturePick {
  sceneId: string;
  shot?: number | undefined;
  plate?: PlateSide | undefined;
  jobId: string | null;
  number: number | null;
}
/** 选一张。返回说了什么、怎样改回去；本来就是它的返回 null。 */
export async function pickPicture(
  call: Call,
  { sceneId, shot, plate, jobId, number }: PicturePick,
): Promise<{ said: string; undo: UndoDraft; stage: Stage } | null> {
  if ((shot === undefined) === (plate === undefined)) {
    throw new ApiError(400, 'invalid_input', 'pictures 的每一项，shot 和 plate 正好填一样');
  }
  const { stage, pictures } = await readBoth(call, sceneId);
  if (shot !== undefined) requireNumbers(stage, [shot]);
  const index = stage.infos.findIndex((info) => info.number === shot);
  const slot = plate
    ? pictures.plates.find(({ side }) => side === plate)
    : pictures.openings[index];
  if (!slot) throw new ApiError(404, 'not_found', '没有这个镜头');
  const name = plate ? `${PLATE_SIDE_LABELS[plate]}的空景` : `镜头 ${shot} 的开场图`;
  const found = slot.candidates.find((one) => one.jobId === jobId);
  if (jobId && found?.number !== number) {
    throw new ApiError(
      400,
      'invalid_input',
      `${name}里，jobId 和编号对不上，没有选。先用 view_candidates 看一遍，再照上面的编号填`,
    );
  }
  if (slot.chosen === jobId && slot.changes.length === 0) return null;
  const item = plate
    ? { kind: 'plate' as const, side: plate }
    : { kind: 'opening' as const, shotId: stage.infos[index]?.shotId ?? '' };
  await call('POST', `${urlOf(sceneId)}/choice`, { ...item, jobId, replaces: slot.choiceId });
  return {
    said: jobId ? `${name}选了第 ${number} 张` : `${name}不用了`,
    undo: {
      ...{ kind: 'pick', sceneId, item, jobId },
      ...{ before: slot.chosen, choiceId: slot.choiceId },
    },
    stage,
  };
}
