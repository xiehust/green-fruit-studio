import { z } from 'zod';
import type {
  EpisodeProgress,
  Job,
  JobKind,
  ShotFailure,
  Spending,
  SpendingByMode,
} from './jobs.ts';
import type { ReferenceKind } from './settings.ts';
import type { ShotLink } from './shots.ts';
import type { AspectRatio, StyleType, WorkKind, WorkSummary } from './works.ts';

/** 首页读到的数据，一次读完。 */
export interface Home {
  /** 全部作品，最近改过的在前。 */
  works: HomeWork[];
  /** 最近改过的一集。一集都没有时为 null。 */
  latest: LatestEpisode | null;
  /** 等人处理的事，要紧的在前。items 只有前几件，total 是总数。 */
  todos: { total: number; items: HomeTodo[] };
  /**
   * 正在进行、不用人管的任务，新的在前。items 只有前几个。changes 是多久会有变化：几分钟之内，
   * 要等很久（批量，或者停下来等人处理的），或者不会变。
   */
  active: { total: number; changes: 'soon' | 'later' | 'never'; items: ActiveJob[] };
  /** 从 monthStart 到现在的花费，按种类。模拟和真实的分开。 */
  month: {
    simulated: Record<JobKind, Spending>;
    real: Record<JobKind, Spending>;
    /** 花了钱、但模型没有填单价的拆剧本有几次。算不出花了多少，所以没有算在 real 里。 */
    unpriced: number;
  };
  workerRunning: boolean;
  /** 归档了几部。归档的不在上面任何一处，只有本月花费照样算在内。 */
  archived: number;
}

/** monthStart 是主人那里这个月开始的时刻，由界面给出，因为服务器不知道主人在哪个时区。 */
export const homeQuerySchema = z.strictObject({ monthStart: z.iso.datetime({ offset: true }) });

/** 收起首页的提醒。只收得起没有花钱、可以不管的那几种。 */
export const dismissalSchema = z.strictObject({
  /** 没有生成成功的，或者没有拆成的任务。 */
  jobIds: z.array(z.uuid()).max(1000).default([]),
  /** 还没有确认的拆分稿。 */
  breakdownIds: z.array(z.uuid()).max(1000).default([]),
});
export type Dismissal = z.input<typeof dismissalSchema>;

/** 收起这件事要发出去的内容。和钱有关的、等着选的不能收起，为 null。 */
export function dismissalOf(todo: HomeTodo): Dismissal | null {
  switch (todo.kind) {
    case 'failed':
      return { jobIds: todo.failures.map(({ jobId }) => jobId) };
    case 'breakdown_failed':
      return { jobIds: [todo.jobId] };
    case 'breakdown':
      return { breakdownIds: [todo.breakdownId] };
    default:
      return null;
  }
}

export interface HomeWork {
  id: string;
  name: string;
  kind: WorkKind;
  aspectRatio: AspectRatio;
  styleType: StyleType;
  /** 封面用最近定稿的地点全景。还没有时为 null。 */
  coverId: string | null;
  /** 作品里任何内容最近一次改动的时间。 */
  changedAt: string;
  spending: SpendingByMode;
  /** 有几件事等人处理。 */
  todos: number;
  position: WorkPosition;
}

/** 做到哪里了，也就是点作品时要去的地方。 */
export type WorkPosition =
  | {
      kind: 'episode';
      episode: HomeEpisode;
      /** 一共几集。 */
      episodes: number;
      shots: number;
      /** 选用了、而且没有过期的。 */
      selected: number;
    }
  | {
      kind: 'script';
      /** 还没有剧本、导入了还没有拆、正在拆、拆好了等人确认、没有拆成。 */
      state: 'none' | 'imported' | 'running' | 'draft' | 'failed';
      scriptEpisodeId: string | null;
    };

export interface HomeEpisode {
  id: string;
  order: number;
  title: string;
}

export interface LatestEpisode {
  episode: HomeEpisode;
  aspectRatio: AspectRatio;
  styleType: StyleType;
  coverId: string | null;
  /** 按先后，和 progress.shots 一一对应。 */
  shots: (ShotLink & { durationMs: number })[];
  /** 和顶栏用的是同一份，所以两边的数字一定一样。 */
  summary: WorkSummary;
  progress: EpisodeProgress;
}

/**
 * 任务为什么停下来等人：不知道有没有扣费；付了钱没有下载好；一直查不到结果；余额不足停下之后又变了，
 * 要确认才接着交；供应商那边暂停了，例如余额不足。按要紧的先后排。
 */
export const ATTENTIONS = ['unknown', 'undelivered', 'stuck', 'confirm', 'paused'] as const;
export type Attention = (typeof ATTENTIONS)[number];

export type HomeTodo = { work: { id: string; name: string } } & (
  | {
      /** agent 提的，等人批准。每一份一件。 */
      kind: 'approval';
      approvalId: string;
      agent: string;
      /** 例如“做 2 个视频”。 */
      what: string;
      cents: number;
      free: boolean;
    }
  | {
      /**
       * 和钱有关，等人决定：可能已经花了钱，或者一直占着预算。因为同一个原因暂停的合成一件，例如余额
       * 不足，充值一次就都好了；要确认才接着交的也合成一件。job 是其中一个。
       */
      kind: 'job';
      /** 合起来有几个任务。 */
      jobs: number;
      why: Attention;
      /** 查不到、没有下载好或者暂停的原因。 */
      problem: string;
      job: Pick<
        Job,
        | 'id'
        | 'kind'
        | 'status'
        | 'shotId'
        | 'shotNumber'
        | 'text'
        | 'simulated'
        | 'free'
        | 'reference'
        | 'isBusy'
      >;
      /** 合起来占用或花了多少。 */
      cents: number;
    }
  | {
      /** 没有拆成，要人重试。 */
      kind: 'breakdown_failed';
      jobId: string;
      scriptEpisode: HomeEpisode;
      problem: string;
    }
  | {
      kind: 'breakdown';
      breakdownId: string;
      scriptEpisode: HomeEpisode;
      scenes: number;
      shots: number;
    }
  | {
      /** 没有生成成功，之后没有再试过。同一集的合成一件。 */
      kind: 'failed';
      episode: HomeEpisode;
      failures: (ShotFailure & { shot: ShotLink })[];
    }
  | {
      kind: 'to_select' | 'expired';
      episode: HomeEpisode;
      shots: (ShotLink & { candidates: number })[];
      /** 过期的原因，去掉重复的。 */
      reasons: string[];
    }
  | {
      /** 镜头用到了、但还没有定稿的，不定稿就不能生成。 */
      kind: 'unapproved';
      references: { kind: ReferenceKind; id: string; name: string }[];
      shots: number;
    }
  | {
      /** 说话的人还没有定稿的标准音，照标准音说的镜头拍不了。 */
      kind: 'voices';
      names: string[];
      shots: number;
    }
);

export type ActiveJob = Pick<
  Job,
  | 'id'
  | 'kind'
  | 'status'
  | 'shotId'
  | 'shotNumber'
  | 'text'
  | 'simulated'
  | 'free'
  | 'createdAt'
  | 'receivedChars'
  | 'mode'
  | 'stall'
  | 'expiresAt'
  | 'providerStatus'
  | 'problem'
  | 'reference'
> & {
  work: { id: string; name: string };
  scriptEpisodeId: string | null;
};
