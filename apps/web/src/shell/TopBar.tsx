import { episodeLabel, spentCents } from '@green-fruit/shared';
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Layers,
  ListTodo,
  Lock,
  type LucideIcon,
  Play,
  Wallet,
} from 'lucide-react';
import { Fragment } from 'react';
import { Link, matchPath, useLocation } from 'react-router';
import { useAgent } from '../agent/AgentProvider.tsx';
import { BudgetSummary } from '../BudgetSummary.tsx';
import { approvalPath, canvasPath, scriptPath } from '../links.ts';
import { useFullPreview } from '../preview/FullPreview.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Menu, MenuFooter, MenuHeading, MenuLink } from '../ui/Menu.tsx';
import { Popover } from '../ui/Popover.tsx';
import { Meter } from '../ui/Progress.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { NotLoaded } from './NotLoaded.tsx';
import { usePlace } from './place.tsx';
import { type StepContext, type StepMark, stepsOf } from './steps.ts';

/** 顶栏：作品和集的位置、一集的步骤、预算。只在一部作品里面显示。 */
export function TopBar() {
  const place = usePlace();
  const { workId, summary, failed, retry } = place;
  return (
    <header className="topbar">
      <div className="crumbs">
        {workId && summary && <Crumbs workId={workId} />}
        {failed && <NotLoaded what={summary ? '最新进度' : '作品信息'} onRetry={retry} />}
      </div>
      {workId && <Steps context={{ ...place, workId }} />}
      <div className="topbar-end">
        <ApprovalPill />
        {summary && <BudgetPill />}
        <PreviewButton />
      </div>
    </header>
  );
}

/** 画布上选中的，或者分镜页打开的那个镜头。别的页面没有。 */
const shotInUrl = (pathname: string, search: string): string | null =>
  matchPath('/shots/:id', pathname)?.params.id ??
  (matchPath('/episodes/:id', pathname) || matchPath('/episodes/:id/cut', pathname)
    ? new URLSearchParams(search).get('shot')
    : null);

function Crumbs({ workId }: { workId: string }) {
  const { summary, episodeId, script } = usePlace();
  const { pathname } = useLocation();
  if (!summary) return null;
  const { work, episodes, scripts } = summary;
  // MV 只有一集，没有别的集可以换。
  if (work.kind === 'mv') {
    return (
      <>
        <Link to={`/works/${workId}`} className="crumb" title={work.name}>
          {work.name}
        </Link>
        <span className="crumb-separator" aria-hidden="true">
          /
        </span>
        <span className="crumb current">MV</span>
      </>
    );
  }
  const drafts = scripts.filter(({ state }) => state !== 'confirmed');
  const draft = drafts.find(({ id }) => id === script?.id);
  const index = episodes.findIndex(({ id }) => id === episodeId);
  const current = episodes[index];
  const label = current
    ? episodeLabel(index + 1, current.title)
    : draft && `剧本 · ${episodeLabel(draft.order, draft.title)}`;
  const all = `/works/${workId}/episodes`;
  return (
    <>
      <Link to={all} className="crumb" title={work.name}>
        {work.name}
      </Link>
      {label && (
        <>
          <span className="crumb-separator" aria-hidden="true">
            /
          </span>
          <Menu
            trigger={
              <button type="button" className="crumb current">
                <span className="cut">{label}</span>
                <span className="visually-hidden">换一集</span>
                <ChevronDown size={14} aria-hidden />
              </button>
            }
          >
            {episodes.map((episode, at) => (
              <MenuLink
                key={episode.id}
                to={canvasPath(episode.id)}
                current={episode.id === episodeId}
              >
                {episodeLabel(at + 1, episode.title)}
              </MenuLink>
            ))}
            {drafts.length > 0 && <MenuHeading>剧本，还没确认</MenuHeading>}
            {drafts.map(({ id, order, title }) => (
              <MenuLink key={id} to={scriptPath(workId, id)} current={id === draft?.id}>
                {episodeLabel(order, title)}
              </MenuLink>
            ))}
            <MenuFooter>
              <MenuLink to={all} icon={Layers} current={pathname === all}>
                管理全部集
              </MenuLink>
            </MenuFooter>
          </Menu>
        </>
      )}
    </>
  );
}

function Steps({ context }: { context: Omit<StepContext, 'shotId'> }) {
  const { pathname, search } = useLocation();
  const shotId = shotInUrl(pathname, search);
  const steps = stepsOf(context.summary);
  return (
    <nav className="steps" aria-label="这一集的步骤">
      {steps.map(({ label, icon: Icon, to, owns, mark, locked }, index) => {
        const active = owns.test(pathname);
        const own = { ...context, shotId: active ? null : shotId };
        const found = mark(own);
        const reason = active ? null : (locked?.(own) ?? null);
        return (
          <Fragment key={label}>
            {index > 0 &&
              (steps[index - 1]?.isOverview ? (
                <span className="steps-line" aria-hidden="true" />
              ) : (
                <ChevronRight size={13} className="steps-separator" aria-hidden="true" />
              ))}
            {reason ? (
              <Tooltip text={reason} side="bottom">
                <button type="button" className="step locked" aria-disabled="true">
                  <Icon size={15} aria-hidden />
                  {label}
                  <Lock size={13} aria-hidden />
                  <span className="visually-hidden">，还不能做：{reason}</span>
                </button>
              </Tooltip>
            ) : (
              <Link
                to={to(own)}
                className={classes('step', active && 'active')}
                aria-current={active ? 'step' : undefined}
                title={
                  found ? `${label}：${found.kind === 'count' ? found.note : found.text}` : label
                }
              >
                <Icon size={15} aria-hidden />
                {label}
                {found && <Mark mark={found} />}
              </Link>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

const MARK_ICONS: Record<'done' | 'todo', LucideIcon> = { done: CircleCheck, todo: CircleAlert };

function Mark({ mark }: { mark: StepMark }) {
  if (mark.kind === 'count') return <span className="step-count">{mark.text}</span>;
  const Icon = MARK_ICONS[mark.kind];
  return (
    <>
      <Icon size={14} strokeWidth={2.2} className={`step-${mark.kind}`} aria-hidden />
      <span className="visually-hidden">{mark.text}</span>
    </>
  );
}

/** 从头看整集，不管选中了哪个镜头。要从选中的看，用页面下面的预演。这一集还没有镜头时不显示。 */
function PreviewButton() {
  const { episodeId, progress, summary } = usePlace();
  const open = useFullPreview();
  if (!episodeId || !progress || progress.shots.length === 0) return null;
  return (
    <Button icon={Play} onClick={() => open({ episodeId, startMs: 0 })}>
      {summary?.work.kind === 'mv' ? '整支预演' : '整集预演'}
    </Button>
  );
}

/** 这部作品里 agent 提的、等着批准的。没有就不显示。 */
function ApprovalPill() {
  const { data } = useAgent();
  const waiting = data?.approvals.here ?? [];
  const [first, ...others] = waiting;
  if (!first) return null;
  return (
    <Link
      to={others.length > 0 ? '/approvals' : approvalPath(first.id)}
      className="budget-pill waiting"
    >
      <ListTodo size={15} aria-hidden />
      {waiting.length} 份等你批准
    </Link>
  );
}

/** 预算用了多少。点开看怎么算的。 */
function BudgetPill() {
  const { workId, summary } = usePlace();
  if (!summary || !workId) return null;
  const { budget } = summary;
  const real = spentCents(budget.spending.real);
  // 花过真实的钱就先看真实的。模拟的金额一定写明是模拟。
  const spent = real > 0 ? real : spentCents(budget.spending.simulated);
  const simulated = real === 0;
  const { limitCents } = budget;
  return (
    <Popover
      title="预算"
      trigger={
        <button type="button" className="budget-pill">
          <Wallet size={15} aria-hidden />
          <span className="visually-hidden">预算</span>
          {limitCents === null ? (
            <>
              {spent > 0 && simulated && <Badge>模拟</Badge>}
              <span>
                已花 <b>{(spent / 100).toFixed(2)}</b> 元
              </span>
            </>
          ) : (
            <>
              {simulated && <Badge>模拟</Badge>}
              <span>
                <b>{(spent / 100).toFixed(2)}</b> / {limitCents / 100} 元
              </span>
              <span className="budget-meter" aria-hidden="true">
                <Meter label="预算" value={spent} max={limitCents} valueText="" />
              </span>
            </>
          )}
        </button>
      }
    >
      <BudgetSummary budget={budget} />
      <ButtonLink to={`/works/${workId}/jobs`} size="small">
        看每一笔花费
      </ButtonLink>
    </Popover>
  );
}
