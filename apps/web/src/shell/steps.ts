import {
  type EpisodeProgress,
  type ScriptStep,
  timelineStateOf,
  type WorkSummary,
} from '@green-fruit/shared';
import {
  Clapperboard,
  FileText,
  Film,
  type LucideIcon,
  Theater,
  UsersRound,
  Workflow,
} from 'lucide-react';
import {
  canvasPath,
  episodeShotsPath,
  finalPath,
  scriptPath,
  shotPagePath,
  voicesPath,
} from '../links.ts';
import type { LastStage } from '../stage/last-stage.ts';
import { stageTarget } from '../stage/scenes.ts';

export interface StepContext {
  workId: string;
  episodeId: string | null;
  /** 在画布、舞台或分镜页正看着的镜头，来回时带过去。没有，或者就在要去的那一步时为 null。 */
  shotId: string | null;
  summary: WorkSummary | null;
  /** 这一集的剧本。手工建的集没有，为 null。 */
  script: ScriptStep | null;
  progress: EpisodeProgress | null;
  /** 成片页正选着的镜头。只有“舞台”跟着它，分镜照旧打开要处理的那个。 */
  finalShotId: string | null;
  /** 这一集上次看的是哪一场的舞台。 */
  lastStage: LastStage | null;
}

/** 步骤名字后面的标记：做完了、还要处理，或者做到第几个。text 是给读屏软件和鼠标提示的说明。 */
export type StepMark =
  | { kind: 'done' | 'todo'; text: string }
  | { kind: 'count'; text: string /** 写在鼠标提示里的说明。 */; note: string };

interface Step {
  label: string;
  icon: LucideIcon;
  to: (context: StepContext) => string;
  /** 哪些页面属于这一步。 */
  owns: RegExp;
  mark: (context: StepContext) => StepMark | null;
  /** 前面还没做完、不能进去的原因。能进去时为 null。 */
  locked?: (context: StepContext) => string | null;
  /** 总览，不是要按先后做的一步，后面用竖线隔开。 */
  isOverview?: boolean;
}

/** 剧本还没确认时，后面的步骤都没有内容可做。手工建的集没有剧本，不受影响。 */
const needsConfirm = ({ script }: StepContext): string | null =>
  script && script.state !== 'confirmed' ? '先在“剧本”里确认场和镜头' : null;

const SCRIPT_MARKS: Record<ScriptStep['state'], StepMark | null> = {
  new: { kind: 'todo', text: '还没有拆' },
  splitting: { kind: 'todo', text: '正在拆' },
  failed: { kind: 'todo', text: '没有拆成' },
  draft: { kind: 'todo', text: '还没确认' },
  confirmed: { kind: 'done', text: '已经确认' },
};

/** 一集的步骤，按先后。只列做好了的；新的一步做好后，在这里加一项，顶栏就会显示。 */
export const STEPS: readonly Step[] = [
  {
    label: '画布',
    icon: Workflow,
    to: ({ workId, episodeId, shotId }) =>
      episodeId ? canvasPath(episodeId, shotId ?? undefined) : `/works/${workId}/episodes`,
    owns: /^\/episodes\/[^/]+\/?$/,
    locked: (context) => needsConfirm(context) ?? (context.episodeId ? null : '这部作品还没有集'),
    mark: () => null,
    isOverview: true,
  },
  {
    label: '剧本',
    icon: FileText,
    to: ({ workId, script }) => scriptPath(workId, script?.id),
    owns: /^\/works\/[^/]+\/script(\/|$)/,
    mark: ({ script }) => script && SCRIPT_MARKS[script.state],
  },
  {
    label: '设定',
    icon: UsersRound,
    // 画面都定好了，只差声音的，直接到那一块。
    to: ({ workId, summary }) =>
      summary &&
      summary.voices.missing > 0 &&
      summary.references.approved === summary.references.total
        ? voicesPath(workId)
        : `/works/${workId}/settings`,
    owns: /^\/(works\/[^/]+\/(settings|characters|locations)|characters|looks|locations)(\/|$)/,
    locked: needsConfirm,
    mark: ({ summary }) => {
      if (!summary || summary.references.total === 0) return null;
      const { approved, total } = summary.references;
      const { missing } = summary.voices;
      const lacks = [
        ...(approved < total ? [`还有 ${total - approved} 个没定稿`] : []),
        ...(missing > 0 ? [`还差 ${missing} 个人的音色`] : []),
      ];
      return lacks.length === 0
        ? { kind: 'done', text: '都已定稿' }
        : { kind: 'todo', text: lacks.join('，') };
    },
  },
  {
    label: '舞台',
    icon: Theater,
    to: ({ workId, episodeId, shotId, finalShotId, progress, lastStage }) =>
      episodeId
        ? stageTarget({ episodeId, shotId: shotId ?? finalShotId, progress, last: lastStage })
        : `/works/${workId}/episodes`,
    owns: /^\/(episodes\/[^/]+\/stage|scenes)(\/|$)/,
    locked: needsConfirm,
    // 可以跳过，所以没有摆过只写个数，不写成还要处理。
    mark: ({ progress }) => {
      const scenes = (progress?.scenes ?? []).filter(({ hasPeople }) => hasPeople);
      if (scenes.length === 0) return null;
      const arranged = scenes.filter((scene) => scene.arranged).length;
      return arranged === scenes.length
        ? { kind: 'done', text: '每一场都摆过了' }
        : {
            kind: 'count',
            text: `${arranged} / ${scenes.length}`,
            note: `先摆站位、出开场图，镜头之间才接得上。${scenes.length} 场里摆过 ${arranged} 场。可以不摆，直接做分镜`,
          };
    },
  },
  {
    label: '分镜',
    icon: Clapperboard,
    to: ({ workId, episodeId, shotId }) =>
      shotId
        ? shotPagePath(shotId)
        : episodeId
          ? episodeShotsPath(episodeId)
          : `/works/${workId}/episodes`,
    owns: /^\/(episodes\/[^/]+\/shots|shots)(\/|$)/,
    locked: needsConfirm,
    mark: ({ progress }) => {
      if (!progress || progress.shots.length === 0) return null;
      const selected = progress.shots.filter(({ stage }) => stage === 'selected').length;
      const total = progress.shots.length;
      const again = progress.shots.filter(
        (shot) => shot.stage === 'selected' && timelineStateOf(shot) !== 'selected',
      ).length;
      const note = `${total} 个镜头里有 ${selected} 个选用过${again > 0 ? `，其中 ${again} 个又在重做，或者等你处理` : ''}`;
      return { kind: 'count', text: `${selected} / ${total}`, note };
    },
  },
  {
    label: '成片',
    icon: Film,
    to: ({ workId, episodeId }) => (episodeId ? finalPath(episodeId) : `/works/${workId}/episodes`),
    owns: /^\/episodes\/[^/]+\/final(\/|$)/,
    // 没有全部选用也能进：可以先看效果，页面上写明还差哪几个。
    locked: (context) =>
      needsConfirm(context) ??
      (context.episodeId === null
        ? '这部作品还没有集'
        : context.progress?.shots.length === 0
          ? '这一集还没有镜头'
          : null),
    mark: () => null,
  },
];
