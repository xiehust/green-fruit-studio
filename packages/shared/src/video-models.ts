import { z } from 'zod';
import { textSchema } from './text.ts';

/** 生成方式。批量便宜，用供应商闲时的算力，不保证什么时候好。 */
export const VIDEO_MODES = ['batch', 'realtime'] as const;
export type VideoMode = (typeof VIDEO_MODES)[number];
export const VIDEO_MODE_LABELS: Record<VideoMode, string> = { batch: '批量', realtime: '实时' };
export const videoModeSchema = z.enum(VIDEO_MODES, '请选择生成方式');

/** 一种生成方式的价格和等待情况。 */
export interface VideoModeOption {
  mode: VideoMode;
  label: string;
  priceNote: string;
  waitNote: string;
  /** 最多等多少小时，到时没有做完就算过期，不收费。没有期限时为 null。 */
  maxWaitHours: number | null;
}

/** 视频模型的编号。有没有这个模型、能不能用，由服务检查。 */
export const videoModelSchema = textSchema().min(1, '请选择视频模型').max(100, '没有这个视频模型');

/** 能选的一个视频模型。能力和价格由服务给出，界面照着显示，不自己写死。 */
export interface VideoModelOption {
  /** 存在作品和生成段里的编号。 */
  id: string;
  label: string;
  /** 模拟的不花钱，花费和真实的分开算。 */
  simulated: boolean;
  minSeconds: number;
  maxSeconds: number;
  maxImages: number;
  resolution: string;
  /** 能用的生成方式，第一个是默认的。 */
  modes: VideoModeOption[];
  /** 选用之后还要再生成更清晰的一版时，写明是什么。直接就是成片清晰度时为 null。 */
  upscale: string | null;
  /** 提交之后还能不能取消。 */
  canCancel: boolean;
  /** 现在能不能选。不能时 problem 写明原因和怎么办。 */
  available: boolean;
  problem: string | null;
}
