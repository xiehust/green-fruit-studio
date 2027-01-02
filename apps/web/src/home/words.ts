import {
  type ActiveJob,
  describeStall,
  episodeLabel,
  type HomeTodo,
  isDelivered,
  JOB_KIND_LABELS,
  jobStatusLabel,
  type LatestEpisode,
  SHOT_STAGE_LABELS,
  type ShotProgress,
  type Spending,
  spentCents,
  type WorkKind,
  type WorkPosition,
} from '@green-fruit/shared';
import { formatPrice, formatYuan } from '../money.ts';
import { listNames } from '../voices/words.ts';

/** 首页各处的文字。都由数据拼出，写在一起才好核对口径。 */

/** 列出几个镜头的编号，太多时只写前几个。 */
function shotNumbers(shots: readonly { number: number }[]): string {
  const shown = shots.slice(0, 4).map(({ number }) => number);
  return `镜头 ${shown.join('、')}${shots.length > shown.length ? ' 等' : ''}`;
}

export interface TodoWords {
  title: string;
  /** 为什么，或者影响什么。作品名另外写。 */
  reason: string;
  action: string;
}

/** 停下来等人处理的任务。 */
function describeWaiting(todo: Extract<HomeTodo, { kind: 'job' }>): TodoWords {
  const { job, jobs, cents, why, problem } = todo;
  const kind = JOB_KIND_LABELS[job.kind];
  // 出图的不属于哪个镜头。
  const name = job.shotNumber === null ? job.text : `镜头 ${job.shotNumber} `;
  // 环境声和重说台词的名称已经写全了，例如“旧站台的环境声”。
  const only =
    job.kind === 'sound' && job.text
      ? `${job.shotNumber === null ? '' : name}${job.text}`
      : `${name}的${kind}`;
  const what = jobs > 1 ? `${name}等 ${jobs} 个${kind}` : only;
  const price = formatPrice(cents, job.simulated, job.free);
  // 不收钱的，说占用和花了多少都没有意义。
  const held = (...others: string[]) =>
    [job.free ? '' : `占用 ${price}`, ...others].filter(Boolean).join(' · ');
  const at = (title: string, reason: string) => ({ title, reason, action: '处理' });
  switch (why) {
    case 'unknown':
      if (job.free) return at(`${what}不确定有没有交到机器上`, '看看它，或者重新生成');
      return job.isBusy
        ? at(`${what}没有出成：供应商太忙`, held('不确定有没有扣费'))
        : at(`${what}不确定有没有扣费`, held());
    case 'undelivered':
      return at(
        `${what}已经生成，${isDelivered(job.kind) ? '没有保存好' : '没有下载好'}`,
        job.free ? '可以重新下载' : `已花 ${price}`,
      );
    case 'stuck':
      return at(
        `${what}${job.free ? '一直没有结果' : '一直查不到结果'}`,
        held(problem || (job.free ? '看看机器，或者结束它' : '')),
      );
    case 'confirm':
      if (!job.shotId) {
        return {
          title: `${what}停着，镜头已经删掉，只能取消`,
          reason: held('做出来也没有镜头能选用'),
          action: '去取消',
        };
      }
      return {
        title: `${what}要你确认才接着交`,
        reason: held(problem),
        action: '去确认',
      };
    case 'paused':
      return at(`${what}${job.status === 'submitted' ? '被供应商' : ''}暂停了`, held(problem));
  }
}

export function describeTodo(todo: HomeTodo): TodoWords {
  switch (todo.kind) {
    case 'job':
      return describeWaiting(todo);
    case 'approval':
      return {
        title: `${todo.agent} 等你批准：${todo.what}`,
        reason: todo.free ? '不另外收费' : `${formatYuan(todo.cents)}，批准了才会花`,
        action: '去看',
      };
    case 'failed': {
      const { failures, episode } = todo;
      const [first] = failures;
      const shots = [...new Map(failures.map(({ shot }) => [shot.id, shot])).values()];
      const kinds = [...new Set(failures.map(({ kind }) => JOB_KIND_LABELS[kind]))].join('和');
      const problems = [...new Set(failures.map(({ problem }) => problem))];
      const what = shots.length === 1 ? `镜头 ${first?.shot.number} ` : `${shots.length} 个镜头`;
      const which = shots.length === 1 ? '' : ` · ${shotNumbers(shots)}`;
      const more = problems.length > 1 ? ` 等 ${problems.length} 种原因` : '';
      return {
        title: `${what}的${kinds}没有生成成功`,
        reason: `第 ${episode.order} 集${which} · ${problems[0]}${more}`,
        action: '查看',
      };
    }
    case 'breakdown_failed': {
      const { order, title } = todo.scriptEpisode;
      return {
        title: `${episodeLabel(order, title)}没有拆成`,
        reason: todo.problem,
        action: '重试',
      };
    }
    case 'breakdown': {
      const { order, title } = todo.scriptEpisode;
      return {
        title: `${episodeLabel(order, title)}的拆分稿等你确认`,
        reason: `${todo.scenes} 场、${todo.shots} 个镜头`,
        action: '去确认',
      };
    }
    case 'to_select': {
      const [first, ...others] = todo.shots;
      const episode = `第 ${todo.episode.order} 集`;
      return others.length === 0
        ? {
            title: `镜头 ${first?.number} 选一个候选`,
            reason: `${episode} · ${first?.candidates} 个候选`,
            action: '去选',
          }
        : {
            title: `${todo.shots.length} 个镜头等你选候选`,
            reason: `${episode} · ${shotNumbers(todo.shots)}`,
            action: '去选',
          };
    }
    case 'expired': {
      const [first, ...others] = todo.shots;
      const reason = `第 ${todo.episode.order} 集 · ${todo.reasons.join('；')}`;
      const title =
        others.length === 0
          ? `镜头 ${first?.number} 可能过期`
          : `${todo.shots.length} 个镜头可能过期`;
      return { title, reason, action: '查看' };
    }
    case 'unapproved': {
      const [only, ...others] = todo.references;
      return {
        title:
          others.length === 0
            ? `${only?.name}还没定稿`
            : `${todo.references.length} 个角色和地点还没定稿`,
        reason: `挡住了 ${todo.shots} 个镜头`,
        action: '去定稿',
      };
    }
    case 'voices':
      return {
        title: `${listNames(todo.names, 2)}的音色还没定`,
        reason: `${todo.shots} 个有台词的镜头等着`,
        action: '去定音色',
      };
  }
}

const SCRIPT_STATES: Record<Extract<WorkPosition, { kind: 'script' }>['state'], string> = {
  none: '还没有剧本',
  imported: '剧本已导入，还没有拆',
  running: '正在拆剧本',
  draft: '拆分稿等你确认',
  failed: '剧本没有拆成',
};

/** 作品卡片上的一句话：做到哪一步。 */
export function describePosition(position: WorkPosition, kind: WorkKind): string {
  if (position.kind === 'script') return SCRIPT_STATES[position.state];
  const { episode, episodes, shots, selected } = position;
  if (kind === 'mv') {
    if (shots === 0) return 'MV · 还没有切镜头';
    return selected === shots ? 'MV · 镜头都选好了' : `MV · 镜头 ${selected} / ${shots}`;
  }
  const which = episodes > 1 ? `${episodes} 集 · 第 ${episode.order} 集` : `第 ${episode.order} 集`;
  if (shots === 0) return `${which}还没有镜头`;
  return selected === shots ? `${which}分镜都选好了` : `${which}分镜 ${selected} / ${shots}`;
}

/** 作品卡片上的金额。还在占用的没有花掉，要写明，做完才知道实际多少。没有时为空。 */
export function describeAmount(spending: Spending): string {
  const { reservedCents, settledCents } = spending;
  if (reservedCents === 0) return settledCents > 0 ? formatYuan(settledCents) : '';
  if (settledCents === 0) return `占用 ${formatYuan(reservedCents)}`;
  return `${formatYuan(spentCents(spending))}，其中占用 ${formatYuan(reservedCents)}`;
}

/** 接着做的那一集停在哪里：第一个还没选好的镜头。正在生成的不用人管，先跳过。 */
export function findStop({ shots, progress, summary }: LatestEpisode): {
  shotId: string | null;
  /** 上次没有生成成功的那个任务。 */
  jobId: string | null;
  /** 停在等人处理的任务上时，是哪个镜头的进展。 */
  waiting: ShotProgress | null;
  text: string;
} {
  const at = progress.shots.findIndex(
    ({ stage, active, attentionJobId }) => attentionJobId || (stage !== 'selected' && !active),
  );
  const shot = shots[at];
  const found = progress.shots[at];
  if (shot && found) {
    return {
      shotId: shot.id,
      jobId: found.failure?.jobId ?? null,
      waiting: found.attentionJobId ? found : null,
      text: `停在镜头 ${shot.number}：${describeStop(found)}`,
    };
  }
  const nothing = { shotId: null, jobId: null, waiting: null };
  if (shots.length === 0) {
    const { song, work } = summary;
    if (work.kind !== 'mv') return { ...nothing, text: '还没有镜头，先建一场' };
    if (!song) return { ...nothing, text: '还没有选歌' };
    return { ...nothing, text: song.isTimed ? '歌选好了，还没有切镜头' : '歌还没有对过歌词' };
  }
  const active = progress.shots.map((one) => one.active).filter((one) => one !== null);
  if (active.length === 0) return { ...nothing, text: '全部镜头都选好了' };
  // 只剩批量时，供应商可能还没开始做，不说正在生成。
  if (active.every((one) => one === 'off')) return { ...nothing, text: '剩下的镜头在等机器打开' };
  if (active.every((one) => one === 'off' || one === 'stalled')) {
    return { ...nothing, text: '剩下的镜头查不到进展，后台还在再查' };
  }
  const isBusy = active.includes('busy');
  return { ...nothing, text: isBusy ? '剩下的镜头正在生成' : '剩下的镜头批量在等' };
}

function describeStop(progress: ShotProgress): string {
  const { stage, reasons, candidates, attentionJobId, failure } = progress;
  if (attentionJobId) return '有任务等你处理';
  if (failure?.stopped) return `上次的${JOB_KIND_LABELS[failure.kind]}：${failure.problem}`;
  if (failure) return `上次的${JOB_KIND_LABELS[failure.kind]}没有生成成功，${failure.problem}`;
  switch (stage) {
    case 'to_select':
      return `${candidates} 个候选等你选`;
    case 'expired':
      return `可能过期，${reasons.join('；')}`;
    case 'not_generated':
      return '内容齐了，可以生成视频';
    case 'no_speech':
      return '还没有配音';
    default:
      // 原因里已经写了是哪个镜头，前面说过，不重复。
      return reasons[0]?.replace(/^镜头 \d+ 的?/, '') ?? SHOT_STAGE_LABELS[stage];
  }
}

/** 正在进行的任务，例如“镜头 5 · 视频”。 */
export const describeJob = ({ kind, shotNumber, text }: ActiveJob) =>
  shotNumber === null
    ? `${kind === 'breakdown' ? '拆剧本' : JOB_KIND_LABELS[kind]}${text && ` · ${text}`}`
    : `镜头 ${shotNumber} · ${JOB_KIND_LABELS[kind]}`;

/** 批量在等供应商处理，可能要等几天。 */
export const isWaitingBatch = ({ mode, status }: ActiveJob) =>
  mode === 'batch' && status === 'submitted';

/** 正在进行的任务做到哪里。批量写明最晚什么时候，免得以为卡住了。 */
export function describeActive(job: ActiveJob): string {
  if (job.stall) return describeStall(job.stall);
  if (!isWaitingBatch(job)) {
    return `${jobStatusLabel(job)}${job.receivedChars > 0 ? `，已收到 ${job.receivedChars} 字` : ''}`;
  }
  if (!job.expiresAt) return '批量，等供应商处理';
  const latest = new Date(job.expiresAt).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `批量，最晚 ${latest}`;
}
