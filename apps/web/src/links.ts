import {
  type AgentTarget,
  type BatchReason,
  type HomeTodo,
  isMusicJob,
  type Job,
  type RecordsPlace,
  type Reference,
  type ShotProgress,
  type WorkKind,
  type WorkPosition,
} from '@green-fruit/shared';
import type { ModelKind } from './models/kinds.ts';

/** 一集的画布，可以直接选中一个镜头。 */
export const canvasPath = (episodeId: string, shotId?: string) =>
  `/episodes/${episodeId}${shotId ? `?shot=${shotId}` : ''}`;

/** 一集的成片页。 */
export const finalPath = (episodeId: string) => `/episodes/${episodeId}/final`;

/** 一支 MV 照歌切的那一页，可以直接选中一个镜头。 */
export const cutPath = (episodeId: string, shotId?: string) =>
  `/episodes/${episodeId}/cut${shotId ? `?shot=${shotId}` : ''}`;

/** “音乐”页上传的那一处。 */
export const UPLOAD_ID = 'upload';
/** 一部作品的音乐：出歌、出配乐、选用和上传。 */
export const musicPath = (workId: string) => `/works/${workId}/music`;

/** 一个镜头的分镜页。 */
export const shotPagePath = (shotId: string) => `/shots/${shotId}`;

/** 一个镜头所在那一段的白模。 */
export const previzPath = (shotId: string) => `${shotPagePath(shotId)}#previz`;

/** 以前一场的舞台。舞台去掉了（ADR 0037），打开会换到那一场的分镜，见 pages/OldStagePage.tsx。 */
export const oldStagePath = (sceneId: string) => `/scenes/${sceneId}/stage`;

/** 一集的场和镜头：新建、调整先后和删除。 */
export const episodeShotsPath = (episodeId: string) => `/episodes/${episodeId}/shots`;

/**
 * 剧本页。scriptEpisodeId 是导入后那一集自己的编号；不写时打开最近导入的那份里第一个还没确认的集。
 */
export const scriptPath = (workId: string, scriptEpisodeId?: string | null) =>
  `/works/${workId}/script${scriptEpisodeId ? `?episode=${scriptEpisodeId}` : ''}`;

/** 点“换剧本”过去时带上，还没有换过的就直接打开导入。 */
export interface RescriptState {
  isImporting: boolean;
}
export const IMPORTING: RescriptState = { isImporting: true };

/** 换剧本：逐处对照。不写 to 时，看以前换过的，或者选一份新的。 */
export const comparePath = (workId: string, episodeId: string, to?: string) =>
  `/works/${workId}/script/compare?of=${episodeId}${to ? `&to=${to}` : ''}`;

/** 去设置某一类模型，设置好之后能回到 from。只有管理员能打开。能回哪些页面见 returnPath。 */
export const modelSettingsPath = (kind: ModelKind, from: string) => `/models/${kind}?from=${from}`;

/** 设定页上“角色的声音”那一块，和里面一个人的那一行。 */
export const VOICES_ID = 'voices';
export const voiceRowId = ({ characterId }: { characterId: string }) => `voice-${characterId}`;
/** 去给角色定音色，写了 characterId 就停在那个人的一行。 */
export const voicesPath = (workId: string, characterId?: string) =>
  `/works/${workId}/settings#${characterId ? voiceRowId({ characterId }) : VOICES_ID}`;

type AnyReference = Pick<Reference, 'kind' | 'id'>;
/** 造型页或地点页。 */
export const referencePath = ({ kind, id }: AnyReference) =>
  `/${kind === 'look' ? 'looks' : 'locations'}/${id}`;
/** 上次停下的地方。为 null 时还没有剧本，要打开导入对话框。 */
export function positionPath(
  workId: string,
  position: WorkPosition,
  kind: WorkKind,
): string | null {
  // MV 还没有切镜头时，画布是空的。
  if (kind === 'mv' && position.kind === 'episode' && position.shots === 0)
    return musicPath(workId);
  if (position.kind === 'episode') return canvasPath(position.episode.id);
  if (position.state === 'none') return null;
  return scriptPath(workId, position.scriptEpisodeId);
}

/** 一个任务所在的地方，直接移到那一条。镜头、造型或地点删了就去作品的生成记录。 */
export function jobPath(
  workId: string,
  {
    id,
    shotId,
    reference,
    kind,
  }: Pick<Job, 'id' | 'shotId' | 'reference'> & { kind?: Job['kind'] },
): string {
  const page =
    kind && isMusicJob(kind) && kind !== 'song_parts'
      ? musicPath(workId)
      : shotId
        ? `/shots/${shotId}`
        : // 地点页上只有出图的记录，环境声的在作品的生成记录里。
          reference && kind !== 'sound'
          ? referencePath(reference)
          : `/works/${workId}/jobs`;
  return `${page}#job-${id}`;
}

/** 镜头页上写英文的那一块。 */
export const ENGLISH_ID = 'english';
/** 去写英文的拍摄说明和要有的声音，直接到那里并打开。平常藏着的也会出来。 */
export const writeSoundPath = (shotId: string) => `${shotPagePath(shotId)}#${ENGLISH_ID}`;

/** 作品的生成记录里，直接到那一条。 */
export const recordPath = (workId: string, jobId: string) => `/works/${workId}/jobs#job-${jobId}`;

/** 余额不足停下的几个，一起确认或者取消。 */
export const heldPath = (workId: string) => `/works/${workId}/jobs#held`;

/**
 * 直接到处理那个任务的地方，不用先打开镜头再找。停下、还没有交出去的一起处理；其余的到它自己那一条。
 * 在画布上的写 episodeId，不离开画布。没有要处理的时为 null。
 */
export function attentionPath(
  workId: string,
  {
    shotId,
    attentionJobId,
    attentionHeld,
  }: Pick<ShotProgress, 'shotId' | 'attentionJobId' | 'attentionHeld'>,
  episodeId?: string,
): string | null {
  if (!attentionJobId) return null;
  if (attentionHeld) return heldPath(workId);
  return episodeId
    ? `${canvasPath(episodeId, shotId)}#job-${attentionJobId}`
    : jobPath(workId, { id: attentionJobId, shotId, reference: null });
}

/** 去作品的“生成记录”处理，和链接上写什么。 */
export const recordsLink = (workId: string, place: RecordsPlace) =>
  place === 'held'
    ? { to: heldPath(workId), text: '去处理停下的视频' }
    : { to: `/works/${workId}/jobs`, text: '去看生成记录' };

/** 去哪里处理。为 null 时打开导入对话框。 */
export function todoPath(todo: HomeTodo): string | null {
  const workId = todo.work.id;
  switch (todo.kind) {
    case 'job':
      // 余额不足停下的，也在那里充值之后接着交，或者取消。
      return todo.why === 'confirm' || (todo.why === 'paused' && todo.job.status === 'queued')
        ? heldPath(workId)
        : jobPath(workId, todo.job);
    case 'approval':
      return approvalPath(todo.approvalId);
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
      return `/shots/${todo.shots[0]?.id}`;
    case 'expired':
      // 直接打开怎么处理的那几步。
      return `/shots/${todo.shots[0]?.id}#next`;
    case 'unapproved': {
      const [only, ...others] = todo.references;
      if (!only || others.length > 0) return `/works/${workId}/settings`;
      return referencePath(only);
    }
    case 'voices':
      return voicesPath(workId);
  }
}

/** agent 提的、等主人批准的一份。 */
export const approvalPath = (id: string) => `/approvals/${id}`;

/** agent 那一步改的内容在哪里，或者它想带主人看的地方。 */
export function agentPath(target: AgentTarget): string {
  switch (target.page) {
    case 'work':
      return `/works/${target.workId}`;
    case 'script':
      return scriptPath(target.workId, target.scriptEpisodeId);
    case 'settings':
      return `/works/${target.workId}/settings`;
    case 'voices':
      return voicesPath(target.workId);
    case 'character':
      return `/characters/${target.id}`;
    case 'look':
    case 'location':
      return referencePath({ kind: target.page, id: target.id });
    case 'episode':
      return canvasPath(target.episodeId, target.shotId);
    case 'shot':
      return shotPagePath(target.shotId);
    case 'previz':
      return previzPath(target.shotId);
    case 'stage':
      return oldStagePath(target.id);
    case 'final':
      return finalPath(target.episodeId);
    case 'cut':
      return cutPath(target.episodeId);
    case 'music':
      return musicPath(target.workId);
    case 'jobs':
      return `/works/${target.workId}/jobs`;
    case 'approval':
      return approvalPath(target.id);
  }
}

/** 一次做很多镜头时，不能做的去哪里处理。from 是现在的地址，设置好模型之后回来。 */
export function batchReasonPath({ place, shotId }: BatchReason, from: string): string {
  switch (place.kind) {
    case 'look':
      return `/looks/${place.id}`;
    case 'location':
      return `/locations/${place.id}`;
    case 'character':
      return `/characters/${place.id}`;
    case 'voice':
      return voicesPath(place.id ?? '');
    case 'models':
      return modelSettingsPath('video', from);
    case 'job':
      return `/shots/${shotId}#job-${place.id}`;
    case 'held':
      return heldPath(place.id ?? '');
    case 'speech':
      return `/shots/${shotId}#speech`;
    case 'previz':
      return previzPath(shotId);
    case 'english':
      return writeSoundPath(shotId);
    case 'shot':
      return `/shots/${shotId}`;
  }
}
