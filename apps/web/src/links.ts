import type { BatchReason, HomeTodo, Job, Reference, WorkPosition } from '@green-fruit/shared';

/** 一集的画布，可以直接选中一个镜头。 */
export const canvasPath = (episodeId: string, shotId?: string) =>
  `/episodes/${episodeId}${shotId ? `?shot=${shotId}` : ''}`;

/** 一集的场和镜头：新建、调整先后和删除。 */
export const episodeShotsPath = (episodeId: string) => `/episodes/${episodeId}/shots`;

/**
 * 剧本页。scriptEpisodeId 是导入后那一集自己的编号；不写时打开最近导入的那份里第一个还没确认的集。
 */
export const scriptPath = (workId: string, scriptEpisodeId?: string | null) =>
  `/works/${workId}/script${scriptEpisodeId ? `?episode=${scriptEpisodeId}` : ''}`;

/** 去设置文字模型，设置好之后能回到剧本的这一集。只有管理员能打开。 */
export const modelSettingsPath = (workId: string, scriptEpisodeId?: string | null) =>
  `/models?from=${scriptPath(workId, scriptEpisodeId)}`;

type AnyReference = Pick<Reference, 'kind' | 'id'>;
/** 造型页或地点页。 */
export const referencePath = ({ kind, id }: AnyReference) =>
  `/${kind === 'look' ? 'looks' : 'locations'}/${id}`;
/** 去选出图和整理提示词用的模型。只有管理员能打开。 */
export const imageModelSettingsPath = (reference: AnyReference) =>
  `/models?from=${referencePath(reference)}`;

/** 上次停下的地方。为 null 时还没有剧本，要打开导入对话框。 */
export function positionPath(workId: string, position: WorkPosition): string | null {
  if (position.kind === 'episode') return canvasPath(position.episode.id);
  if (position.state === 'none') return null;
  return scriptPath(workId, position.scriptEpisodeId);
}

/** 一个任务所在的地方，直接移到那一条。镜头、造型或地点删了就去作品的生成记录。 */
export function jobPath(
  workId: string,
  { id, shotId, reference }: Pick<Job, 'id' | 'shotId' | 'reference'>,
): string {
  const page = shotId
    ? `/shots/${shotId}`
    : reference
      ? referencePath(reference)
      : `/works/${workId}/jobs`;
  return `${page}#job-${id}`;
}

/** 去哪里处理。为 null 时打开导入对话框。 */
export function todoPath(todo: HomeTodo): string | null {
  const workId = todo.work.id;
  switch (todo.kind) {
    case 'job':
      return jobPath(workId, todo.job);
    case 'breakdown_failed':
    case 'breakdown':
      return scriptPath(workId, todo.scriptEpisode.id);
    case 'failed': {
      const [first] = todo.failures;
      return first
        ? jobPath(workId, { id: first.jobId, shotId: first.shot.id, reference: null })
        : null;
    }
    case 'to_select':
    case 'expired':
      return `/shots/${todo.shots[0]?.id}`;
    case 'unapproved': {
      const [only, ...others] = todo.references;
      if (!only || others.length > 0) return `/works/${workId}/settings`;
      return referencePath(only);
    }
  }
}

/** 一次做很多镜头时，不能做的去哪里处理。 */
export function batchReasonPath({ place, shotId }: BatchReason): string {
  switch (place.kind) {
    case 'look':
      return `/looks/${place.id}`;
    case 'location':
      return `/locations/${place.id}`;
    case 'character':
      return `/characters/${place.id}`;
    case 'models':
      return '/models';
    case 'job':
      return `/shots/${shotId}#job-${place.id}`;
    case 'speech':
      return `/shots/${shotId}#speech`;
    case 'shot':
      return `/shots/${shotId}`;
  }
}
