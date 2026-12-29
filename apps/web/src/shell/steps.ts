import type { EpisodeProgress, WorkSummary } from '@green-fruit/shared';
import { Clapperboard, type LucideIcon, UsersRound } from 'lucide-react';

export interface StepContext {
  workId: string;
  episodeId: string | null;
  summary: WorkSummary | null;
  progress: EpisodeProgress | null;
}

/** 步骤名字后面的标记：做完了、还要处理，或者做到第几个。text 是给读屏软件和鼠标提示的说明。 */
export type StepMark = { kind: 'done' | 'todo'; text: string } | { kind: 'count'; text: string };

interface Step {
  label: string;
  icon: LucideIcon;
  to: (context: StepContext) => string;
  /** 哪些页面属于这一步。 */
  owns: RegExp;
  mark: (context: StepContext) => StepMark | null;
}

/** 一集的步骤，按先后。只列做好了的；新的一步做好后，在这里加一项，顶栏就会显示。 */
export const STEPS: readonly Step[] = [
  {
    label: '设定',
    icon: UsersRound,
    to: ({ workId }) => `/works/${workId}/settings`,
    owns: /^\/(works\/[^/]+\/(settings|characters|locations)|characters|looks|locations)(\/|$)/,
    mark: ({ summary }) => {
      if (!summary || summary.references.total === 0) return null;
      const { approved, total } = summary.references;
      return approved === total
        ? { kind: 'done', text: '都已定稿' }
        : { kind: 'todo', text: `还有 ${total - approved} 个没定稿` };
    },
  },
  {
    label: '分镜',
    icon: Clapperboard,
    to: ({ workId, episodeId }) =>
      episodeId ? `/episodes/${episodeId}` : `/works/${workId}/episodes`,
    owns: /^\/(episodes|shots)(\/|$)/,
    mark: ({ progress }) => {
      if (!progress || progress.shots.length === 0) return null;
      const selected = progress.shots.filter(({ stage }) => stage === 'selected').length;
      return { kind: 'count', text: `${selected} / ${progress.shots.length}` };
    },
  },
];
