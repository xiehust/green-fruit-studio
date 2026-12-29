import type {
  CanvasReference,
  EpisodeCanvas,
  Scene,
  ShotProgress,
  ShotSummary,
} from '@green-fruit/shared';
import type { Tone } from '../ui/Badge.tsx';
import { referenceKey } from './layout.ts';

/** 画布上选中的一样东西，写在地址里，去了别的页面再回来还在。 */
export type Selection =
  | { kind: 'shot'; shot: ShotSummary; scene: Scene; sceneNumber: number }
  | { kind: 'reference'; reference: CanvasReference };

/** 地址里问号后面的写法，例如 ?shot=编号。没有选中时为空。 */
export type Target = { kind: 'shot' | 'look' | 'location'; id: string } | null;

export function readTarget(params: URLSearchParams): Target {
  for (const kind of ['shot', 'look', 'location'] as const) {
    const id = params.get(kind);
    if (id) return { kind, id };
  }
  return null;
}

/** 选中的内容可能刚被删掉，这时当作没有选。 */
export function findSelection(canvas: EpisodeCanvas, target: Target): Selection | null {
  if (!target) return null;
  if (target.kind !== 'shot') {
    const reference = canvas.references.find(
      ({ kind, id }) => kind === target.kind && id === target.id,
    );
    return reference ? { kind: 'reference', reference } : null;
  }
  for (const [index, scene] of canvas.episode.scenes.entries()) {
    const shot = scene.shots.find(({ id }) => id === target.id);
    if (shot) return { kind: 'shot', shot, scene, sceneNumber: index + 1 };
  }
  return null;
}

/** 一个镜头用到的定稿，见 referenceKey。 */
export const usedBy = (shot: ShotSummary, scene: Scene): string[] => [
  ...shot.lookIds.map((id) => referenceKey({ kind: 'look', id })),
  referenceKey({ kind: 'location', id: scene.locationId }),
];

/** 用到一份定稿的镜头，按先后。 */
export const shotsUsing = ({ episode }: EpisodeCanvas, reference: CanvasReference) =>
  episode.scenes.flatMap((scene) =>
    scene.shots.filter((shot) => usedBy(shot, scene).includes(referenceKey(reference))),
  );

/** 等人处理的镜头：停下来的、没有成功的、等着选的和可能过期的。正在生成的先不用管。 */
export const needsAttention = (shot: ShotProgress): boolean =>
  shot.attentionJobId !== null ||
  (shot.active === null &&
    (shot.failure !== null || shot.stage === 'to_select' || shot.stage === 'expired'));

export interface SceneCounts {
  selected: number;
  waiting: number;
  active: number;
  /** 还没有做出视频，也没有在做的。 */
  untouched: number;
}

/** 每个镜头只算进一处，加起来就是全部。 */
export function countScene(shots: readonly ShotProgress[]): SceneCounts {
  const counts = { selected: 0, waiting: 0, active: 0, untouched: 0 };
  for (const shot of shots) {
    if (needsAttention(shot)) counts.waiting += 1;
    else if (shot.active) counts.active += 1;
    else if (shot.stage === 'selected') counts.selected += 1;
    else counts.untouched += 1;
  }
  return counts;
}

/** 卡片下面的一个小标记：做到哪了，以及念给读屏软件的话。 */
export interface Mark {
  tone: Tone | undefined;
  text: string;
}

export function marksOf(shot: ShotProgress): { speech: Mark | null; video: Mark; selection: Mark } {
  const { speech, candidates, active, stage, hasSelection } = shot;
  const expired = stage === 'expired';
  return {
    speech:
      speech.lines === 0
        ? null
        : speech.ready === speech.lines
          ? { tone: 'ok', text: '配音好了' }
          : {
              tone: speech.ready > 0 ? 'warn' : undefined,
              text: `还差 ${speech.lines - speech.ready} 句配音`,
            },
    video:
      candidates > 0
        ? { tone: expired ? 'warn' : 'ok', text: `${candidates} 个候选` }
        : { tone: active ? 'run' : undefined, text: active ? '正在做' : '还没有视频' },
    selection: hasSelection
      ? { tone: expired ? 'warn' : 'ok', text: '选用了' }
      : { tone: candidates > 0 ? 'warn' : undefined, text: '还没选用' },
  };
}

/** 代表一份定稿的那张图：造型用脸部特写，地点用全景。 */
export const coverOf = ({ images }: CanvasReference): string | undefined =>
  (images.find(({ purpose }) => purpose === 'face' || purpose === 'wide') ?? images[0])?.id;
