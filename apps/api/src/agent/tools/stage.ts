import { reviewStage } from '@green-fruit/previz';
import {
  type ContactSheet,
  PLATE_SIDES,
  PREVIZ_FRAMES_MAX,
  type SavedStage,
  STAGE_COLORS,
  STAGE_ITEMS,
  STAGE_POSES,
  type Stage,
  type StageCamera,
  type StageShot,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import { type Activity, cut, type ToolAnswer } from './tool.ts';

/*
 * 舞台，放在白模的两个工具里：全部工具的说明合起来有上限，另开两个放不下。写法不在格式里写全，在 references/stage.md。
 * 人用名字写，镜头用编号写，不用抄一长串编号。
 */

const amount = z.number().optional();
const placed = { x: amount, z: amount, facing: amount };
export const stageInputSchema = z.strictObject({
  sceneId: z.uuid(),
  version: z.int().positive(),
  note: z.string().optional(),
  people: z
    .array(
      z.strictObject({
        who: z.string().min(1),
        ...placed,
        height: amount,
        color: z.enum(STAGE_COLORS).optional(),
      }),
    )
    .max(20)
    .default([]),
  shots: z
    .array(
      z.strictObject({
        number: z.int().positive(),
        camera: z
          .strictObject({
            aims: z.array(z.string()).max(20).optional(),
            aimHeight: amount,
            angle: amount,
            distance: amount,
            height: amount,
            lens: amount,
          })
          .optional(),
        plate: z
          .strictObject({
            side: z.enum(PLATE_SIDES).optional(),
            crop: z.strictObject({ x: z.number(), y: z.number(), width: z.number() }).optional(),
          })
          .nullable()
          .optional(),
        actors: z
          .array(
            z.strictObject({
              who: z.string().min(1),
              pose: z.enum(STAGE_POSES).default('stand'),
              joints: z.record(z.string(), z.record(z.string(), z.number())).optional(),
              item: z.enum(STAGE_ITEMS).optional(),
              ...placed,
              away: z.literal(true).optional(),
            }),
          )
          .max(20)
          .optional(),
      }),
    )
    .max(100)
    .default([]),
});
/** 给模型看的：细的在 references/stage.md，这里只写有哪几样。 */
export const SHOWN_STAGE = {
  type: 'object',
  properties: {
    sceneId: { type: 'string' },
    version: { type: 'integer' },
    note: { type: 'string' },
    people: { type: 'array', items: { type: 'object' } },
    shots: { type: 'array', items: { type: 'object' } },
  },
  required: ['sceneId', 'version'],
};
type StageInput = z.output<typeof stageInputSchema>;

const urlOf = (sceneId: string) => `/api/scenes/${sceneId}/stage`;
/** 一次最多列这么多字的镜头，和拼图一样最多 16 个。 */
const SHOTS_MAX_LENGTH = 4000;

export async function viewStage(call: Call, sceneId: string, from: number): Promise<ToolAnswer> {
  const stage = await call<Stage>('GET', urlOf(sceneId));
  if (stage.shots.length === 0) {
    throw new ApiError(409, 'not_ready', '这一场还没有镜头，先加镜头');
  }
  const { text, data, image } = await describe(call, stage, from);
  return {
    text: `${stage.arranged ? '' : '这一场还没有摆过，下面是程序先排的。'}${text}改它用 save_previz 的 stage，写法见 references/stage.md；满意了用 show_owner（stage）带主人看。`,
    data,
    ...(image ? { image } : {}),
  };
}

/** 图、数和要留意的。 */
async function describe(call: Call, stage: Stage, from: number) {
  const nameOf = namesOf(stage);
  const { seen } = reviewStage(stage, stage.aspectRatio);
  const all = stage.shots.map((shot, index) => {
    const info = stage.infos[index];
    const own = seen.get(shot.shotId) ?? [];
    const { aims, ...camera } = shot.camera;
    return {
      number: info?.number,
      action: cut(info?.action ?? '', 40),
      // 拍的时候照白模，舞台管不到。
      ...(info?.hasPreviz ? { hasPreviz: true } : {}),
      camera: { aims: aims.map(nameOf), ...camera },
      ...(shot.plate ? { plate: shot.plate } : {}),
      ...(shot.actors.length > 0
        ? {
            actors: shot.actors.map(({ characterId, ...one }) => ({
              who: nameOf(characterId),
              ...one,
            })),
          }
        : {}),
      /** 从画面左边数起。 */
      sees: own.map(({ characterId }) => nameOf(characterId)),
    };
  });
  const shots: typeof all = [];
  let length = 0;
  for (const one of all.slice(from - 1, from - 1 + PREVIZ_FRAMES_MAX)) {
    length += JSON.stringify(one).length;
    if (shots.length > 0 && length > SHOTS_MAX_LENGTH) break;
    shots.push(one);
  }
  const next = from + shots.length <= all.length ? from + shots.length : null;
  const sheet =
    shots.length > 0
      ? await call<ContactSheet>('GET', `${urlOf(stage.sceneId)}/contact-sheet?from=${from - 1}`)
      : null;
  const notes = notesOf(stage, nameOf);
  const lines = sheet?.rows.map((row, index) => `第 ${index + 1} 行 镜头 ${row}`).join('；');
  return {
    text: `${lines ? `图里从左到右：${lines}。` : ''}${notes.length > 0 ? '要留意的见 notes。' : ''}`,
    data: {
      sceneId: stage.sceneId,
      version: stage.version,
      label: stage.label,
      ...(stage.note ? { ownerWants: stage.note } : {}),
      people: stage.people.map(({ characterId, ...one }) => ({ who: nameOf(characterId), ...one })),
      shots,
      next,
      ...(notes.length > 0 ? { notes } : {}),
    },
    image: sheet && { contentType: sheet.contentType, base64: sheet.base64 },
  };
}

/** 左右反了的，和画面里的人与出场对不上的。 */
function notesOf(stage: Stage, nameOf: (id: string) => string): string[] {
  const { seen, inFrame, flips } = reviewStage(stage, stage.aspectRatio);
  const numberOf = (id: string) => stage.infos.find(({ shotId }) => shotId === id)?.number;
  return [
    ...flips.map(
      ({ a, b, shotId, flipped, byCamera }) =>
        `镜头 ${numberOf(shotId)} 里${nameOf(a)}在${nameOf(b)}左边，镜头 ${numberOf(flipped)} 里反了：${byCamera ? '机位过了轴线' : '人在这个镜头里换了边，要让观众看到他走过去，不然挪回来'}`,
    ),
    ...stage.infos.flatMap(({ shotId, number, cast }) => {
      const visible = (seen.get(shotId) ?? []).map(({ characterId }) => characterId);
      const missing = cast.filter((id) => !visible.includes(id));
      const extra = (inFrame.get(shotId) ?? []).flatMap(({ characterId }) =>
        cast.includes(characterId) ? [] : characterId,
      );
      return [
        ...(missing.length > 0 ? [`镜头 ${number} 里看不到${missing.map(nameOf).join('、')}`] : []),
        ...(extra.length > 0
          ? [
              `镜头 ${number} 照得到${extra.map(nameOf).join('、')}站的地方，出场里没有写，所以图上没画。真的在就写进出场，不在就写 away`,
            ]
          : []),
      ];
    }),
  ].slice(0, 20);
}

const namesOf = ({ characters }: Stage) => {
  const names = new Map(characters.map(({ characterId, name }) => [characterId, name]));
  return (id: string) => names.get(id) ?? '';
};

export async function saveStage(
  { call, activityId }: { call: Call; activityId: string },
  { sceneId, version, note, people, shots }: StageInput,
): Promise<ToolAnswer & { activity: Activity | null }> {
  const before = await call<Stage>('GET', urlOf(sceneId));
  if (before.version !== version) {
    throw new ApiError(409, 'version_conflict', '舞台刚在别处摆过');
  }
  const idOf = (who: string) => {
    const found = before.characters.find(({ name }) => name === who);
    if (found) return found.characterId;
    const known = before.characters.map(({ name }) => name).join('、') || '还没有人';
    throw new ApiError(400, 'invalid_input', `这一场出场的人里没有“${cut(who, 40)}”，有：${known}`);
  };
  const saved = await call<SavedStage>('PATCH', urlOf(sceneId), {
    ...{ version, saveId: activityId },
    ...(note === undefined ? {} : { note }),
    people: people.map(({ who, ...own }) => ({
      ...before.people.find(({ characterId }) => characterId === idOf(who)),
      ...own,
    })),
    shots: shots.map(({ number: wanted, camera, plate, actors }): StageShot => {
      const info = before.infos.find((one) => one.number === wanted);
      const old = before.shots.find(({ shotId }) => shotId === info?.shotId);
      if (!old) {
        const known = before.infos.map((one) => one.number).join('、');
        throw new ApiError(400, 'invalid_input', `这一场没有镜头 ${wanted}，有：${known}`);
      }
      const { aims, ...rest } = camera ?? {};
      // null 是不自己定了，照机位算。
      const behind = plate === undefined ? old.plate : (plate ?? undefined);
      return {
        shotId: old.shotId,
        ...(behind ? { plate: behind } : {}),
        // 没有写的项不在里面，不会把原来的盖掉。
        camera: {
          ...old.camera,
          ...(rest as Partial<StageCamera>),
          ...(aims ? { aims: aims.map(idOf) } : {}),
        },
        actors:
          actors?.map(({ who, ...own }) => ({ characterId: idOf(who), ...own })) ?? old.actors,
      };
    }),
  });
  const first = Math.max(
    0,
    saved.infos.findIndex((one) => one.number === shots[0]?.number),
  );
  const { text, data, image } = await describe(call, saved, first + 1);
  const wrote = saved.wrote.flatMap((one) => one.shots);
  return {
    text: [
      '摆好了。',
      text,
      wrote.length > 0 && `镜头 ${wrote.join('、')} 的开场站位也跟着写了。`,
      ...saved.kept.map(
        ({ shots: own, why }) => `镜头 ${own.join('、')} 的开场站位没有换：${KEPT[why]}。`,
      ),
      '自己先看图：左右、远近、谁挡住谁；满意了用 show_owner（stage）带主人看。',
    ]
      .filter(Boolean)
      .join(''),
    data,
    ...(image ? { image } : {}),
    activity: {
      workId: saved.workId,
      episodeId: saved.episodeId,
      summary: `${before.arranged ? '改了' : '摆了'}“${saved.label}”的舞台`,
      target: { page: 'stage', id: sceneId },
      // 倒着做：先换回舞台，再换回它写的文字。
      undo: [
        ...saved.wrote.map((one) => ({
          ...{ kind: 'edit' as const, what: 'segments' as const, id: one.segmentId },
          ...{ saveId: one.saveId, before: { blocking: one.before } },
          beforeSaveId: one.beforeSaveId,
        })),
        {
          ...{ kind: 'stage' as const, sceneId, saveId: activityId },
          before: saved.before,
          beforeSaveId: before.saveId,
        },
      ],
    },
  };
}
/** 为什么没有跟着换。 */
const KEPT: Record<SavedStage['kept'][number]['why'], string> = {
  written: '是主人自己写的',
  filmed: '已经拍过，换了会标过期',
  english: '写好了英文的拍摄说明，换了就对不上',
};
