import {
  type ActiveJob,
  type Attention,
  type Dismissal,
  dismissalOf,
  type Home,
  type HomeTodo,
  JOB_KIND_LABELS,
  type JobKind,
  type Spending,
  spentCents,
} from '@green-fruit/shared';
import {
  CircleHelp,
  CirclePause,
  CircleX,
  CloudAlert,
  Columns3,
  DownloadCloud,
  FileCheck,
  FileWarning,
  History,
  Lock,
  type LucideIcon,
  Mic,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { jobPath, scriptPath, todoPath } from '../links.ts';
import { formatYuan, SIMULATED_NOTE } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { Panel } from '../ui/Panel.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { describeActive, describeJob, describeTodo, isWaitingBatch } from './words.ts';

const JOB_ICONS: Record<Attention, LucideIcon> = {
  unknown: CircleHelp,
  undelivered: DownloadCloud,
  stuck: CloudAlert,
  confirm: Wallet,
  paused: CirclePause,
};

function lookOf(todo: HomeTodo): { icon: LucideIcon; tone: 'bad' | 'warn' } {
  switch (todo.kind) {
    case 'job':
      return { icon: JOB_ICONS[todo.why], tone: 'bad' };
    case 'approval':
      return { icon: Wallet, tone: 'warn' };
    case 'breakdown_failed':
      return { icon: FileWarning, tone: 'bad' };
    case 'failed':
      return { icon: CircleX, tone: 'bad' };
    case 'breakdown':
      return { icon: FileCheck, tone: 'warn' };
    case 'to_select':
      return { icon: Columns3, tone: 'warn' };
    case 'expired':
      return { icon: History, tone: 'warn' };
    case 'unapproved':
      return { icon: Lock, tone: 'warn' };
    case 'voices':
      return { icon: Mic, tone: 'warn' };
  }
}

const keyOf = (todo: HomeTodo) =>
  [
    todo.kind,
    todo.work.id,
    'job' in todo && todo.job.id,
    'approvalId' in todo && todo.approvalId,
    'episode' in todo && todo.episode.id,
    'scriptEpisode' in todo && todo.scriptEpisode.id,
  ].join();

/** 要你处理：每条写明哪部作品、为什么，和一个直达的按钮。 */
export function Todos({
  todos: { total, items },
  onImport,
  refresh,
}: {
  todos: Home['todos'];
  /** 打开这部作品的导入对话框。 */
  onImport: (workId: string) => void;
  /** 收起之后重新读取。 */
  refresh: () => Promise<void>;
}) {
  const { run, busy, problem } = useAction();
  const dismiss = (dismissal: Dismissal) =>
    run('收起', async () => {
      await api('POST', '/api/home/dismissals', { body: dismissal });
      await refresh();
      notify('已收起，其他成员也不再看到。再试一次又没有成功，或者改了拆分稿时，会重新提醒');
    });
  return (
    <Panel
      title="要你处理"
      aria-label="要你处理"
      actions={total > 0 && <Badge tone="warn">{total}</Badge>}
      className="side-panel"
    >
      {total === 0 && <p className="muted">现在没有要你处理的。</p>}
      {items.length > 0 && (
        <ul className="todos">
          {items.map((todo) => {
            const { icon: Icon, tone } = lookOf(todo);
            const { title, reason, action } = describeTodo(todo);
            const path = todoPath(todo);
            // 同样的“去选”会有好几个，读屏软件要听得出是哪一个。
            const label = `${action}：${todo.work.name}，${title}`;
            const dismissal = dismissalOf(todo);
            return (
              <li key={keyOf(todo)}>
                <span className={`todo-icon tone-${tone}`}>
                  <Icon size={16} aria-hidden />
                </span>
                <div className="todo-text">
                  <strong>{title}</strong>
                  <span className="muted">
                    {todo.work.name} · {reason}
                  </span>
                </div>
                <div className="todo-actions">
                  {path ? (
                    <ButtonLink to={path} size="small" aria-label={label}>
                      {action}
                    </ButtonLink>
                  ) : (
                    <Button size="small" aria-label={label} onClick={() => onImport(todo.work.id)}>
                      {action}
                    </Button>
                  )}
                  {dismissal && (
                    <Button
                      variant="quiet"
                      size="small"
                      disabled={busy}
                      aria-label={`收起：${todo.work.name}，${title}`}
                      onClick={() => void dismiss(dismissal)}
                    >
                      收起
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Problem text={problem} />
      {total > items.length && (
        <p className="muted">
          一共 {total} 件，先列最要紧的 {items.length} 件，处理完会接着列。
        </p>
      )}
    </Panel>
  );
}

/** 正在生成的任务，会自己刷新。 */
export function ActiveJobs({
  active: { total, items },
  workerRunning,
}: {
  active: Home['active'];
  workerRunning: boolean;
}) {
  return (
    <Panel
      title="正在生成"
      aria-label="正在生成"
      actions={total > 0 && <span className="muted">{total} 个</span>}
      className="side-panel"
    >
      {total === 0 && <p className="muted">现在没有在生成的。关掉页面也不影响生成。</p>}
      {total > 0 && !workerRunning && (
        <p className="tone-warn">后台任务进程没有在运行，启动之后会接着做。</p>
      )}
      {items.length > 0 && (
        <ul className="active-jobs">
          {items.map((job) => (
            <li key={job.id}>
              <div className="active-title">
                <Link to={activePath(job)} className="strong-link">
                  {describeJob(job)}
                </Link>
                <span className="muted">{describeActive(job)}</span>
              </div>
              {!isWaitingBatch(job) && !job.stall && (
                <ProgressBar label={`${describeJob(job)}：${describeActive(job)}`} value={null} />
              )}
              <span className="muted">
                {[job.work.name, job.problem].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
      {total > items.length && <p className="muted">还有 {total - items.length} 个在排队。</p>}
    </Panel>
  );
}

const activePath = (job: ActiveJob) =>
  job.kind === 'breakdown'
    ? scriptPath(job.work.id, job.scriptEpisodeId)
    : jobPath(job.work.id, job);

const KINDS: JobKind[] = [
  'video',
  'speech',
  'voice_sample',
  'image',
  'sound',
  'breakdown',
  'image_prompt',
  'song',
  'score',
  'song_parts',
];
const SMALL: JobKind[] = ['image_prompt', 'voice_sample', 'song', 'score', 'song_parts'];

/** 本月花费。真实的和模拟的分开写，免得以为花了钱。 */
export function MonthSpending({ month }: { month: Home['month'] }) {
  const totalOf = (kinds: Record<JobKind, Spending>) =>
    KINDS.reduce((sum, kind) => sum + spentCents(kinds[kind]), 0);
  const [real, simulated] = [totalOf(month.real), totalOf(month.simulated)];
  return (
    <Panel
      title="本月花费"
      aria-label="本月花费"
      actions={<span className="muted">按提交的时间算</span>}
      className="side-panel"
    >
      {(real > 0 || month.unpriced > 0 || simulated === 0) && (
        <Amounts label="真实花费" kinds={month.real} total={real} unpriced={month.unpriced} />
      )}
      {simulated > 0 && (
        <Amounts label={SIMULATED_NOTE} kinds={month.simulated} total={simulated} />
      )}
    </Panel>
  );
}

function Amounts({
  label,
  kinds,
  total,
  unpriced = 0,
}: {
  label: string;
  kinds: Record<JobKind, Spending>;
  total: number;
  /** 没有填单价、算不出花了多少的拆剧本有几次。 */
  unpriced?: number;
}) {
  // 只有没填单价的，写 0.00 元会像是免费。
  const isUnknown = (kind: JobKind) =>
    kind === 'breakdown' && unpriced > 0 && spentCents(kinds[kind]) === 0;
  const reserved = KINDS.reduce((sum, kind) => sum + kinds[kind].reservedCents, 0);
  return (
    <div className="month">
      <p className="month-total">
        <strong>{(total / 100).toFixed(2)}</strong> 元<span className="muted">{label}</span>
      </p>
      {total > 0 && (
        <div className="month-bar" aria-hidden="true">
          {KINDS.filter((kind) => spentCents(kinds[kind]) > 0).map((kind) => (
            <span
              key={kind}
              className={`kind-${kind}`}
              style={{ flexGrow: spentCents(kinds[kind]) }}
            />
          ))}
        </div>
      )}
      <dl>
        {/* 整理提示词和试听只花几分钱，花过才列。 */}
        {KINDS.filter((kind) => !SMALL.includes(kind) || spentCents(kinds[kind]) > 0).map(
          (kind) => (
            <div key={kind}>
              <dt>
                <span className={`month-dot kind-${kind}`} aria-hidden="true" />
                {JOB_KIND_LABELS[kind]}
              </dt>
              <dd>{isUnknown(kind) ? '没填单价' : formatYuan(spentCents(kinds[kind]))}</dd>
            </div>
          ),
        )}
      </dl>
      {unpriced > 0 && (
        <p className="muted">有 {unpriced} 次拆剧本用的模型没填单价，花费没有算进来。</p>
      )}
      {reserved > 0 && (
        <p className="muted">其中 {formatYuan(reserved)}还在占用，等有了结果再结算。</p>
      )}
    </div>
  );
}
