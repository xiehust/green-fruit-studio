import { z } from 'zod';

/** 哪一类内容变了，由数据库的触发器写（迁移 0016 和 0017）。以后别处加的新的一类，也照样转给网页。 */
export const CHANGE_KINDS = [
  /** 作品的设置和预算。 */
  'works',
  /** 角色、造型、地点、参考图和定稿。 */
  'settings',
  'episodes',
  /** 场、生成段、镜头和台词。 */
  'shots',
  /** 生成任务和它们的结果。 */
  'jobs',
  /** 选用和“继续用”。 */
  'choices',
  /** 剧本、拆分稿和换剧本。 */
  'scripts',
  /** 成片的裁切、字幕和音乐。 */
  'final',
  /** 导出的成片，做的途中一直在变。 */
  'exports',
  /** 首页收起的提醒。 */
  'reminders',
  'models',
  'members',
  /** agent 连上或断开、做了一步、被叫停，由迁移 0017 的触发器发。 */
  'agent',
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** 有内容变了，只写在哪里，不写变成了什么。 */
export interface Change {
  /** null 表示和作品无关，或者变的作品太多。 */
  work: string | null;
  /** null 表示和哪一集无关，或者不知道是哪一集。 */
  episode: string | null;
  kind: string;
}

/** /api/changes 发给网页的。 */
export type ChangesMessage =
  /** 从现在起变了都会说。missed：之前可能漏了，要重新读一次。 */
  | { type: 'live'; missed: boolean }
  /** 接口服务和数据库断开了，变了不会说。 */
  | { type: 'lost' }
  /** agoMs：是多久以前变的。在那之后才开始读的，读到的已经是新的。 */
  | { type: 'changes'; changes: (Change & { agoMs: number })[] }
  /** 隔一会儿说一次，网页靠它知道没有断。 */
  | { type: 'beat' };

/** 隔这么久说一次 beat。 */
export const CHANGES_BEAT_MS = 5000;

/** 镜头右边打开的是哪个标签。 */
export const SHOT_TABS = ['content', 'previz', 'generate', 'records'] as const;
export type ShotTab = (typeof SHOT_TABS)[number];

const placeSchema = z.strictObject({
  /** 页面的地址，不带域名。 */
  path: z
    .string()
    .max(500)
    .regex(/^\/[\w\-./?=&#%:~+]*$/),
  workId: z.uuid().nullable(),
  episodeId: z.uuid().nullable(),
  shotId: z.uuid().nullable(),
  tab: z.enum(SHOT_TABS).nullable(),
});
export type ViewedPlace = z.infer<typeof placeSchema>;

/** 网页告诉服务主人在看哪里。 */
export const viewingInputSchema = z.strictObject({
  /** 是哪个窗口，每次打开页面都是新的编号。 */
  windowId: z.uuid(),
  /** 关掉了这个窗口时为 null。 */
  place: placeSchema.nullable(),
});
export type ViewingInput = z.infer<typeof viewingInputSchema>;

/** 主人在看哪里。 */
export interface Viewing extends ViewedPlace {
  /** 最近一次在这个窗口里操作的时间。 */
  at: string;
}
