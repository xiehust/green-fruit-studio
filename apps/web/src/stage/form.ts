import { completeStage } from '@green-fruit/previz';
import {
  STAGE_ITEM_LABELS,
  STAGE_POSE_LABELS,
  type Stage,
  type StageActor,
  type StageCamera,
  type StageContent,
  type StagePerson,
  type StageShot,
} from '@green-fruit/shared';
import { mergeForm, sameContent } from '../useVersionedForm.ts';

/** 一个人、一个镜头各是一项，这样两边改了不同的人或者镜头时，冲突之后能合到一起。 */
export type StageForm = { note: string } & Record<`person:${string}`, StagePerson> &
  Record<`shot:${string}`, StageShot>;

export const toForm = ({ note, people, shots }: StageContent): StageForm => ({
  note,
  ...Object.fromEntries(people.map((one) => [`person:${one.characterId}`, one])),
  ...Object.fromEntries(shots.map((one) => [`shot:${one.shotId}`, one])),
});

/**
 * 页面上显示的：改过的照表单，没有改的照最新的。出场的人和镜头会在别处变，这时舞台的版本不变，所以每次都照最新的来列。
 * 没有自己摆过机位的镜头照现在的人重新排，和存好之后看到的一样。
 */
export function contentOf(form: StageForm, saved: StageContent, newest: Stage): StageContent {
  const old = toForm(saved);
  const merged = mergeForm(form, old, toForm(newest));
  const people = newest.people.map((one) => merged[`person:${one.characterId}`] ?? one);
  const own = newest.shots.flatMap(({ shotId }) => {
    const shot = merged[`shot:${shotId}`];
    const isPlaced =
      newest.placed.includes(shotId) || !sameContent(form[`shot:${shotId}`], old[`shot:${shotId}`]);
    return shot && isPlaced ? shot : [];
  });
  const { shots } = completeStage(
    { people, shots: own },
    { shots: newest.infos, aspectRatio: newest.aspectRatio },
  );
  return { note: merged.note, people, shots };
}

/** 只交改过的，而且现在还在这一场里的。别的交了会被拒绝。 */
export function toChanges(form: StageForm, saved: StageContent, newest: Stage) {
  const old = toForm(saved);
  const people = newest.people.flatMap(({ characterId }) => {
    const own = form[`person:${characterId}`];
    return own && !sameContent(own, old[`person:${characterId}`]) ? own : [];
  });
  const shots = newest.shots.flatMap(({ shotId }) => {
    const own = form[`shot:${shotId}`];
    return own && !sameContent(own, old[`shot:${shotId}`]) ? own : [];
  });
  return {
    changes: {
      ...(form.note === saved.note ? {} : { note: form.note }),
      ...(people.length > 0 ? { people } : {}),
      ...(shots.length > 0 ? { shots } : {}),
    },
  };
}

/** 冲突时逐项列出来。照 newest 的先后列，两份才对得上。 */
export function describeStage(data: StageContent, { characters, infos }: Stage) {
  const nameOf = (id: string) =>
    characters.find(({ characterId }) => characterId === id)?.name ?? '不出场的人';
  return [
    { label: '想怎么站', value: data.note },
    ...characters.map(({ characterId, name }) => {
      const own = data.people.find((one) => one.characterId === characterId);
      return { label: name, value: own ? describePlace(own) : '' };
    }),
    ...infos.map(({ shotId, number }) => {
      const own = data.shots.find((one) => one.shotId === shotId);
      return {
        label: `镜头 ${number}`,
        value: own
          ? [
              describeCamera(own.camera, nameOf),
              ...own.actors.map((one) => describeActor(one, nameOf)),
            ]
              .filter(Boolean)
              .join('；')
          : '',
      };
    }),
  ];
}
const describePlace = ({ x, z, facing, height }: StagePerson) =>
  `左右 ${x} 米，前后 ${z} 米，朝向 ${facing} 度，高 ${height} 米`;
function describeCamera(camera: StageCamera, nameOf: (id: string) => string): string {
  const { aims, angle, distance, height, lens, aimHeight } = camera;
  return `对着${aims.map(nameOf).join('、') || '大家'}的 ${aimHeight} 米高，${describeAngle(angle)}，远 ${distance} 米，高 ${height} 米，${lens} 毫米`;
}
function describeActor(actor: StageActor, nameOf: (id: string) => string): string {
  if (actor.away) return `${nameOf(actor.characterId)}不在`;
  const own = [
    actor.joints ? '自己摆的姿势' : STAGE_POSE_LABELS[actor.pose],
    actor.item && `拿着${STAGE_ITEM_LABELS[actor.item]}`,
    actor.x !== undefined && `站到左右 ${actor.x}、前后 ${actor.z}，朝向 ${actor.facing}`,
  ].filter(Boolean);
  return `${nameOf(actor.characterId)}${own.join('，')}`;
}
/** 人朝哪边。0 朝右，90 背对正面。 */
export const describeFacing = (facing: number) =>
  ['朝右', '朝右后方', '背对正面', '朝左后方', '朝左', '朝左前方', '朝着正面', '朝右前方'][
    Math.round(facing / 45) % 8
  ];

/** 从哪一边拍。0 是正面，往右绕是正的。 */
export function describeAngle(angle: number): string {
  const size = Math.abs(angle);
  if (size < 3) return '正面';
  if (size > 177) return '正背后';
  const side = angle > 0 ? '右' : '左';
  return size > 100
    ? `背后偏${side} ${Math.round(180 - size)} 度`
    : `${side}边 ${Math.round(size)} 度`;
}
