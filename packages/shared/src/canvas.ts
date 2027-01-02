import type { EpisodeProgress, Job } from './jobs.ts';
import type { ApprovalStatus, ImagePurpose, ReferenceKind } from './settings.ts';
import type { Episode } from './shots.ts';
import type { AspectRatio } from './works.ts';

/** 这一集的镜头用到的一个造型或地点，画在画布左边。 */
export interface CanvasReference {
  kind: ReferenceKind;
  id: string;
  /** 造型写成“阿栀 · 校服”。 */
  name: string;
  status: ApprovalStatus;
  /** 当前定稿是第几版，镜头用的就是它。还没有定稿时为 null。 */
  approvedNumber: number | null;
  /** 当前定稿的图。还没有定稿时是正在用的参考图。 */
  images: { id: string; purpose: ImagePurpose }[];
  /** 造型所属角色的音色。没有选、或者是地点时为 null。 */
  voice: string | null;
}

/**
 * 画布上的全部内容，一次读完。节点和连线都由它算出来：用了哪个造型看镜头的 lookIds，
 * 用了哪个地点看场的 locationId。
 */
export interface EpisodeCanvas {
  episode: Episode;
  aspectRatio: AspectRatio;
  /** 造型在前，按第一次出场的先后；然后是地点。 */
  references: CanvasReference[];
  /** 这一集的剧本，写开头几句。手工建的集没有剧本，为 null。 */
  script: { id: string; excerpt: string } | null;
  /** MV 用的是哪首歌，没有选时为 null。漫剧没有这一项。 */
  song?: { name: string; isTimed: boolean } | null;
  progress: EpisodeProgress;
  /** 有正在用的白模的段。只说有没有、能不能用，内容去那一段的“白模”看。 */
  previzes: CanvasPreviz[];
}
export interface CanvasPreviz {
  segmentId: string;
  /** 和现在的镜头对不上的说明，这时不能用。对得上时为空。 */
  mismatch: string;
}

/** 一集里还没有结束、或者等人处理的任务，新的在前。 */
export interface EpisodeJobs {
  jobs: Job[];
  workerRunning: boolean;
}
