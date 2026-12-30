import {
  AGENT_UNDO_DAYS,
  type AgentActivity,
  type AgentOverview,
  type StoppedExports as StoppedExportsState,
} from '@green-fruit/shared';
import {
  Bot,
  CircleAlert,
  CircleCheck,
  Eye,
  FileText,
  Film,
  Hand,
  Image as ImageIcon,
  Lock,
  type LucideIcon,
  Pencil,
  Play,
  Scissors,
  Undo2,
  Video,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { ago, useNow } from '../ago.ts';
import { ApiFailure, api } from '../api.ts';
import { describeTotal } from '../approvals/words.ts';
import { agentPath, approvalPath, finalPath } from '../links.ts';
import { formatYuan } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { useBackground } from '../shell/background.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { Notice } from '../ui/Notice.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { changesOf } from '../useKeepFresh.ts';
import { useAgent } from './AgentProvider.tsx';
import { UnfinishedJobs } from './UnfinishedJobs.tsx';
import './agent.css';

/** 右边一栏：agent 做了什么、因为主人的哪句话，能改回去，也能让它停下。 */
export function AgentPanel() {
  const { data, failed, retry, isOpen, setOpen } = useAgent();
  if (!data?.hasConnected || !isOpen) return null;
  return (
    <aside className="agent-panel" aria-label="agent 在做什么">
      <header className="agent-head">
        <div className="agent-title">
          <Bot size={17} aria-hidden />
          <h2>agent 在做什么</h2>
          <IconButton icon={X} label="收起这一栏" size="small" onClick={() => setOpen(false)} />
        </div>
        <Control overview={data} />
      </header>
      {failed && (
        <div className="agent-problem">
          <NotLoaded what="它最近做了什么" onRetry={retry} />
        </div>
      )}
      <Waiting approvals={data.approvals.here} />
      {data.allowance && (
        <p className="agent-allowance">
          {data.stopped ? '停着，额度现在用不了，还剩 ' : '额度还能花 '}
          <b>{formatYuan(data.allowance.leftCents)}</b>
          <Link to="/approvals">改或收回</Link>
        </p>
      )}
      {data.activities.length === 0 ? (
        <p className="muted agent-empty">
          它在这里还没有做过什么。做了的都会列出来，不花钱的能改回去。
        </p>
      ) : (
        <ol className="agent-list">
          {data.activities.map((activity) => (
            <ActivityItem key={activity.id} activity={activity} />
          ))}
        </ol>
      )}
    </aside>
  );
}

/** 等主人批准的几份，放在最上面。 */
function Waiting({ approvals }: { approvals: AgentOverview['approvals']['here'] }) {
  if (approvals.length === 0) return null;
  return (
    <section className="agent-waiting" aria-label="等你批准">
      <h3>等你批准（{approvals.length}）</h3>
      <ul>
        {approvals.map((approval) => (
          <li key={approval.id}>
            <Link to={approvalPath(approval.id)}>
              <span>{approval.what}</span>
              <b>{describeTotal(approval)}</b>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 连着哪一家，让它停下，或者放开。 */
function Control({ overview: { connected, stopped } }: { overview: AgentOverview }) {
  const { run, busy, problem } = useAction();
  return (
    <>
      <div className="agent-control">
        {connected.length === 0 ? (
          <Badge>现在没有连着</Badge>
        ) : (
          connected.map((name) => (
            <Badge key={name} tone="ok">
              {name} 已连接
            </Badge>
          ))
        )}
        {stopped ? (
          <Button
            size="small"
            variant="primary"
            icon={Play}
            disabled={busy}
            onClick={() => void run('放开', () => api('POST', '/api/agent/resume'))}
          >
            让它继续
          </Button>
        ) : (
          <Button
            size="small"
            icon={Hand}
            disabled={busy}
            onClick={() => void run('让它停下', () => api('POST', '/api/agent/stop'))}
          >
            {busy ? '正在停' : '让它停下'}
          </Button>
        )}
      </div>
      {stopped && (
        <Notice tone="warning" role="status">
          <p>
            {stopped.by}{' '}
            让它停下了。它现在只能看，不能改，也不能再花钱。已经提交的任务照常做完，不算它还在动。
          </p>
        </Notice>
      )}
      {stopped && <StoppedExports />}
      {stopped && <UnfinishedJobs />}
      <Problem text={problem} />
    </>
  );
}

/** 停下之后，它的导出怎么样了。不花钱，所以和还会扣费的任务分开说。 */
function StoppedExports() {
  const { data, failed, retry } = useBackground<StoppedExportsState>(
    '/api/agent/stopped-exports',
    changesOf('agent', 'exports'),
  );
  if (!data) return failed ? <NotLoaded what="它开始的导出" onRetry={retry} /> : null;
  const { cancelled, running } = data;
  if (cancelled === 0 && running.length === 0) return null;
  return (
    <Notice tone="info" label="它开始的导出">
      {cancelled > 0 && <p>它排着还没开始的 {cancelled} 份导出，一起取消了。</p>}
      {running.map(({ episodeId, name }) => (
        <p key={episodeId}>
          {name}的导出还在做，不花钱。不要的话，<Link to={finalPath(episodeId)}>去成片页取消</Link>
          。
        </p>
      ))}
    </Notice>
  );
}

const ICONS: Record<string, LucideIcon> = {
  show_owner: Eye,
  add_script: FileText,
  submit_breakdown: FileText,
  confirm_breakdown: CircleCheck,
  use_image: ImageIcon,
  approve_reference: Lock,
  generate: Video,
  change_jobs: Video,
  choose_candidate: CircleCheck,
  edit_final: Scissors,
  export_final: Film,
};

function ActivityItem({ activity }: { activity: AgentActivity }) {
  const { status, tool, summary, quote, target, changes, at, agent } = activity;
  const now = useNow();
  const isDone = status === 'done';
  const Icon = isDone ? (ICONS[tool] ?? Pencil) : CircleAlert;
  return (
    <li className={classes('agent-item', status, activity.undo === 'undone' && 'undone')}>
      <span className="agent-icon">
        <Icon size={15} aria-hidden />
      </span>
      <div className="agent-body">
        <p className="agent-summary">{summary}</p>
        <Changes changes={changes} />
        {activity.undo === 'undone' && <p className="muted">{activity.undoneBy} 已经改回去了</p>}
        <div className="agent-foot">
          <span className="muted" title={`${agent}，${new Date(at).toLocaleString('zh-CN')}`}>
            {quote && `你说“${quote}” · `}
            {ago(at, now)}
          </span>
          {isDone && target && activity.undo !== 'undone' && (
            <Link to={agentPath(target)} className="agent-link">
              去看
            </Link>
          )}
          <Undo activity={activity} />
        </div>
      </div>
    </li>
  );
}

/** 一处改动直接写出来，几处的收着，点开才看。 */
function Changes({ changes }: Pick<AgentActivity, 'changes'>) {
  const [only, ...others] = changes;
  if (!only) return null;
  const list = (
    <ul className="agent-changes">
      {changes.map(({ label, before, after }) => (
        <li key={label}>
          <span className="muted">{label}：</span>
          {before && <del>{before}</del>}
          {before && ' → '}
          {after || <span className="muted">清空了</span>}
        </li>
      ))}
    </ul>
  );
  if (others.length === 0) return list;
  return (
    <details>
      <summary>
        {only.before === null ? '写了' : '改了'} {changes.length} 处
      </summary>
      {list}
    </details>
  );
}

/** 改回去之后会从不花钱变成真的花钱的，服务先不做，写明是哪几个镜头。 */
const turnsRealOf = (error: unknown): string[] | null =>
  error instanceof ApiFailure && error.code === 'quote_changed'
    ? (error.latest as { turnsReal: string[] }).turnsReal
    : null;

function Undo({ activity: { id, undo, tool } }: { activity: AgentActivity }) {
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const [isExplained, setExplained] = useState(false);
  if (undo === 'expired') {
    return (
      <button type="button" className="agent-link" onClick={() => setExplained(!isExplained)}>
        {isExplained ? `过了 ${AGENT_UNDO_DAYS} 天，原来的内容不留着了` : '太久了，不能改回去'}
      </button>
    );
  }
  if (undo !== 'yes') return null;
  const start = async () => {
    // 建好的一整集会没有了，先问一句。别的改回去之后，内容都还在 agent 或主人手里，再改一次就行。
    if (tool === 'confirm_breakdown') {
      const isSure = await confirm({
        title: '不要刚建好的这一集了吗？',
        body: '这一集的场和镜头会删掉，一起新建的角色和地点没有动过的也删掉。拆分稿还在，可以再改、再确认。',
        confirm: '改回去',
        danger: true,
      });
      if (!isSure) return;
    }
    await run('改回去', async () => {
      const send = (accepted: string[]) =>
        api<{ kept: string[] }>('POST', `/api/agent/activities/${id}/undo`, { body: { accepted } });
      const done = await send([]).catch(async (error) => {
        const turnsReal = turnsRealOf(error);
        if (!turnsReal) throw error;
        const isSure = await confirm({
          title: '改回去之后，这几个镜头会真的花钱',
          body: turnsReal.join('；'),
          confirm: '改回去',
        });
        return isSure ? send(turnsReal) : null;
      });
      if (!done) return;
      const { kept } = done;
      notify(
        kept.length > 0 ? `改回去了。${kept.join('、')}已经改过或用上了，留着没有删` : '改回去了',
      );
    });
  };
  return (
    <>
      <Button
        size="small"
        variant="quiet"
        icon={Undo2}
        disabled={busy}
        onClick={() => void start()}
      >
        改回去
      </Button>
      <Problem text={problem} />
    </>
  );
}
