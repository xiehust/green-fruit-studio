import { z } from 'zod';
import type { RecordsPlace } from './errors.ts';
import type { ShotLink } from './shots.ts';

/** 一次最多动这么多段。同一场里不会更多。 */
const SEGMENTS_MAX = 100;
const unique = (ids: string[]) => new Set(ids).size === ids.length;

/**
 * 把几段的镜头重新分组：合成一段，或者拆开。segments 是看到的现在的段，groups 是想要的分法，都按先后。
 * 镜头要正好是这几段现在的镜头，对不上说明刚在别处改过。已经是这样分的，重复提交没有关系。
 */
export const regroupSchema = z.strictObject({
  segments: z.array(z.uuid()).min(1).max(SEGMENTS_MAX).refine(unique),
  groups: z
    .array(z.array(z.uuid()).min(1))
    .min(1)
    .max(SEGMENTS_MAX)
    .refine((groups) => unique(groups.flat())),
});
export type RegroupInput = z.infer<typeof regroupSchema>;

/** 一种分法里的一段。 */
export interface RegroupedPart {
  shots: ShotLink[];
  /** 一次请求生成几秒。时长还不合适时，按最接近的算。 */
  seconds: number;
  /** 每出一个候选多少钱。 */
  cents: number;
  modelLabel: string;
  /** 价格是模拟的，不是真的花钱。模拟和真实的不能加在一起。 */
  simulated: boolean;
  /** 真的生成，但不收钱，例如用自己部署的模型。 */
  free: boolean;
}

/** 重新分组之前先看：省多少，有什么代价。 */
export interface RegroupPreview {
  before: RegroupedPart[];
  after: RegroupedPart[];
  /** 不能这样分的原因，和去哪里处理。为空就可以。 */
  problems: { text: string; place: RecordsPlace | null }[];
  /** 改了之后，原来不花钱的镜头会变成真的花钱：用模拟的，或者用自己部署的。为空就没有。 */
  turnsReal: string[];
  /** 会失去什么、要注意什么。 */
  costs: string[];
  /** 好处，除了省钱，例如以前的候选又能用了。 */
  gains: string[];
}

export interface Regrouped {
  segments: { id: string; shots: ShotLink[] }[];
}
