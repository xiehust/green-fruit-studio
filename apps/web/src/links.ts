import type { HomeTodo, WorkPosition } from '@green-fruit/shared';

/**
 * 剧本页。scriptEpisodeId 是导入后那一集自己的编号；不写时打开最近导入的那份里第一个还没确认的集。
 */
export const scriptPath = (workId: string, scriptEpisodeId: string | null = null) =>
  `/works/${workId}/script${scriptEpisodeId ? `?episode=${scriptEpisodeId}` : ''}`;

/** 剧本页还没有合并进来，先打开导入对话框，不放走不通的链接。合并时删掉它和用到它的地方。 */
export const HAS_SCRIPT_PAGE = false;

/** 上次停下的地方。为 null 时还没有剧本，要打开导入对话框。 */
export function positionPath(workId: string, position: WorkPosition): string | null {
  if (position.kind === 'episode') return `/episodes/${position.episode.id}`;
  if (position.state === 'none' || !HAS_SCRIPT_PAGE) return null;
  return scriptPath(workId, position.scriptEpisodeId);
}

/** 一个任务所在的地方，直接移到那一条。镜头删了就去作品的生成记录。 */
export const jobPath = (workId: string, job: { id: string; shotId: string | null }) =>
  `${job.shotId ? `/shots/${job.shotId}` : `/works/${workId}/jobs`}#job-${job.id}`;

/** 去哪里处理。为 null 时打开导入对话框。 */
export function todoPath(todo: HomeTodo): string | null {
  const workId = todo.work.id;
  switch (todo.kind) {
    case 'job':
      return jobPath(workId, todo.job);
    case 'breakdown_failed':
    case 'breakdown':
      return HAS_SCRIPT_PAGE ? scriptPath(workId, todo.scriptEpisode.id) : null;
    case 'failed': {
      const [first] = todo.failures;
      return first ? jobPath(workId, { id: first.jobId, shotId: first.shot.id }) : null;
    }
    case 'to_select':
    case 'expired':
      return `/shots/${todo.shots[0]?.id}`;
    case 'unapproved': {
      const [only, ...others] = todo.references;
      if (!only || others.length > 0) return `/works/${workId}/settings`;
      return `/${only.kind === 'look' ? 'looks' : 'locations'}/${only.id}`;
    }
  }
}
