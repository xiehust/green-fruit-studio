import {
  type Allowance,
  type AllowanceTerms,
  type Approval,
  type ApprovalDetails,
  type ApprovalList,
  type Approving,
  seenOf,
} from '@green-fruit/shared';
import { Check, Undo2, Wallet } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ago, useNow } from '../ago.ts';
import { api } from '../api.ts';
import { describeBack, restoreWorks } from '../archive/actions.ts';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { approvalPath } from '../links.ts';
import { formatYuan } from '../money.ts';
import { PriceHold } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { useSession } from '../session.tsx';
import { useBackground } from '../shell/background.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { Page } from '../shell/Page.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';
import { LockedContext } from '../ui/locked.ts';
import { Modal } from '../ui/Modal.tsx';
import { scrollByPage } from '../ui/movement.ts';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { notify } from '../ui/Toast.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { useAction } from '../useAction.ts';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { AFFECTS, ALLOWANCES_URL, AllowanceFields, Allowances } from './Allowances.tsx';
import { ApprovalLinks } from './ApprovalsPage.tsx';
import { type AllowanceDraft, describeUntil, draftToAdd, termsOf } from './allowance-draft.ts';
import { Items } from './Items.tsx';
import {
  approveLabel,
  describeBilling,
  describeUnsure,
  lookOf,
  titleOf,
  totalsOf,
} from './words.ts';
import './approvals.css';

/** agent 提的一份：做什么、多少钱，主人点一下批准，或者不批准。 */
export function ApprovalPage() {
  const { id = '' } = useParams();
  const url = `/api/approvals/${encodeURIComponent(id)}`;
  const { state, reload } = useLoad<Approval>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Proposal key={loaded.id} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

const ASKING = '批准之前什么都不会提交，它自己也点不了。';
/** 不用登录时，什么程序都打得开网页，不能再说它点不了。 */
const ASKING_WITHOUT_SIGN_IN =
  '批准之前什么都不会提交。规矩是只能由你来点，但是现在网页不用登录，它不守规矩的话也点得了。';

function Proposal({ loaded, url }: { loaded: Approval; url: string }) {
  const { needsSignIn } = useSession();
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  const { work, status, isExpired, agent, quote, createdAt } = latest;
  // 镜头、定稿、价格和预算变了，都可能不能再批准。
  useKeepFresh(
    read,
    changesInWork(work.id, 'agent', 'works', 'settings', 'shots', 'jobs', 'choices', 'models'),
    { loaded },
  );
  const { state: details } = useLoad<(ApprovalDetails | null)[]>(`${url}/details`);
  const now = useNow();
  const { text, tone } = lookOf(latest);
  const isOpen = status === 'pending' && !isExpired;
  const outcome = useRef<HTMLDivElement>(null);
  const [wasOpen] = useState(isOpen);
  // 刚点的按钮没有了，焦点会掉到页面最上面。放到写着结果的地方，用键盘的人接着往下就行。
  useEffect(() => {
    if (!wasOpen || isOpen) return;
    const timer = setTimeout(() => {
      if (document.activeElement !== document.body) return;
      scrollByPage(outcome.current, { block: 'nearest' });
      outcome.current?.focus({ preventScroll: true });
    });
    return () => clearTimeout(timer);
  }, [wasOpen, isOpen]);
  return (
    <Page
      title={titleOf(latest)}
      back={<Link to="/approvals">全部等你批准的</Link>}
      actions={<Badge tone={tone}>{text}</Badge>}
    >
      <div className="approval">
        <div className="approval-main">
          <p className="approval-from">
            {agent} {ago(createdAt, now)}提的，在{' '}
            <Link to={`/works/${work.id}`}>《{work.name}》</Link>
            里。{quote && <>因为你说：“{quote}”。</>}
            {isOpen && (needsSignIn ? ASKING : ASKING_WITHOUT_SIGN_IN)}
          </p>
          <RefreshProblem problem={problem} refresh={refresh} />
          <div ref={outcome} tabIndex={-1} className="approval-outcome">
            <Outcome approval={latest} />
          </div>
          <Models approval={latest} />
          <Items approval={latest} details={details.status === 'ready' ? details.data : null} />
          {isOpen && latest.isArchived && <Shelved work={work} refresh={refresh} />}
          {isOpen && !latest.isArchived && (
            <Decision approval={latest} url={url} refresh={refresh} />
          )}
        </div>
        <aside className="approval-side" aria-label="这部作品的额度和别的几份">
          <LockedContext value={latest.isArchived}>
            <Allowances work={work} />
          </LockedContext>
          <Recent workId={work.id} except={latest.id} />
        </aside>
      </div>
    </Page>
  );
}

/** 作品归档了，取回来才能批准。这一份不作废，过了 24 小时照样作废。 */
function Shelved({ work, refresh }: { work: Approval['work']; refresh: () => Promise<void> }) {
  const { run, busy, problem } = useAction();
  const restore = () =>
    run('取回来', async () => {
      notify(describeBack(await restoreWorks([work.id])));
      await refresh();
    });
  return (
    <Notice tone="warning" label="作品已归档">
      <p>《{work.name}》已归档，现在不能批准。什么都没有提交，也没有花钱。</p>
      <div className="actions">
        <Button icon={Undo2} disabled={busy} onClick={() => void restore()}>
          把作品取回来
        </Button>
      </div>
      <Problem text={problem} />
    </Notice>
  );
}

/** 用哪个模型、是不是真的花钱，写在最显眼的地方。 */
function Models({ approval: { items, kind } }: { approval: Approval }) {
  if (kind === 'cancel') return null;
  return (
    <ul className="approval-models" aria-label="用的模型">
      {totalsOf(items).map((total) => (
        <li key={`${total.kind} ${total.model}`} className={total.kind}>
          <strong>{total.model}</strong>
          <span>{describeBilling(total)}</span>
        </li>
      ))}
    </ul>
  );
}

/** 已经有结果的，或者现在不能批准的，写明为什么。 */
function Outcome({ approval }: { approval: Approval }) {
  const { status, isExpired, reason, changes, decidedBy, jobs, work, kind, fromAllowance } =
    approval;
  if (status === 'approved') {
    const done = jobs.filter((job) => job.status === 'succeeded').length;
    return (
      <Notice tone="success" role="status">
        <p>
          {fromAllowance ? `从 ${decidedBy} 给的额度里花的，` : `${decidedBy} 批准了，`}
          {kind === 'submit' ? `提交了 ${jobs.length} 个，做好了 ${done} 个。` : '已经照做。'}
          {reason}
        </p>
        <div className="actions">
          <ButtonLink to={`/works/${work.id}/jobs`} size="small">
            看生成记录
          </ButtonLink>
        </div>
      </Notice>
    );
  }
  if (status === 'pending' && !isExpired) {
    if (changes.length === 0) return null;
    return (
      <Notice tone="warning" role="status">
        <p>
          <strong>提出来之后又变了，现在不能批准：</strong>
        </p>
        <ul>
          {changes.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
        <p>要按新的内容做，请让 agent 重新提一份。</p>
      </Notice>
    );
  }
  if (approval.maybeDone) {
    return (
      <Notice tone="warning" role="status">
        <p>
          <strong>{describeUnsure(approval)}。</strong>
          {reason}，恢复之后的记录里看不到，所以这一份作废了。
        </p>
        <CheckFirst approval={approval} then="再决定要不要重新做。" />
      </Notice>
    );
  }
  return (
    <Notice tone="info" role="status">
      <p>
        什么都没有提交，也没有花钱。
        {status === 'declined' && (reason ? `你写的原因：${reason}` : '没有写原因。')}
        {status !== 'declined' && reason}
      </p>
    </Notice>
  );
}

/** 到哪里核对。自己部署的不收钱，没有控制台。 */
function CheckFirst({ approval, then }: { approval: Approval; then: string }) {
  const { kind, free, items, work } = approval;
  if (kind === 'cancel') {
    return (
      <p>
        先看<Link to={`/works/${work.id}/jobs`}>生成记录</Link>里现在怎么样，{then}
      </p>
    );
  }
  const consoles = [...new Set(items.flatMap(({ consoleUrl }) => consoleUrl ?? []))];
  return (
    <>
      <p>
        {free ? '先看看你的机器上有没有做过，' : '先到供应商的控制台核对有没有扣过费，'}
        {then}
      </p>
      {consoles.map((url) => (
        <p key={url}>
          <a href={url} target="_blank" rel="noreferrer">
            打开供应商的控制台{consoles.length > 1 && `（${new URL(url).host}）`}
          </a>
        </p>
      ))}
    </>
  );
}

/** 恢复备份之前提过一样的，批准之前要先核对，不然可能花两次。 */
function Repeats({ approval }: { approval: Approval }) {
  const { mayRepeat, free } = approval;
  if (mayRepeat.length === 0) return null;
  return (
    <Notice tone="warning" label="可能已经做过">
      <p>
        <strong>可能已经做过{free ? '' : '、花过钱'}。</strong>
        恢复备份之前提过一样的：
        {mayRepeat.map(({ id, what }, index) => (
          <span key={id}>
            {index > 0 && '、'}
            <Link to={approvalPath(id)}>{what}</Link>
          </span>
        ))}
        。那之后可能已经批准过，恢复之后的记录里看不到。
      </p>
      <CheckFirst approval={approval} then={free ? '再批准。' : '再批准，不然可能花两次。'} />
    </Notice>
  );
}

function Decision({
  approval,
  url,
  refresh,
}: {
  approval: Approval;
  url: string;
  refresh: () => Promise<void>;
}) {
  const { fingerprint, changes, limitCents, leftCents, free, work, id } = approval;
  const { run, busy, problem } = useAction();
  const [isDeclining, setDeclining] = useState(false);
  const { data: allowances } = useBackground<Allowance[]>(ALLOWANCES_URL, AFFECTS);
  const current = allowances?.find((one) => one.work.id === work.id) ?? null;
  /** 顺手给的额度，和选的时候看到的那一笔。null 是只批准这一次。 */
  const [grant, setGrant] = useState<Granting | null>(null);
  const terms = grant && termsOf(grant.draft, grant.now);
  // 上面写的“加上之后一共多少”已经不对了，不能照着点。
  const isStale = grant !== null && keyOfSeen(grant.now) !== keyOfSeen(current);
  const wrong = isStale
    ? '额度刚刚在别处改过。请先选“只批准这一次”，再重新选'
    : terms && 'problem' in terms
      ? terms.problem
      : '';
  const isAdmin = useSession().user.role === 'admin';
  // 重复点、没收到回答再点，服务器都只提交一次，返回第一次的结果。
  const approve = () => {
    if (wrong) return;
    const body: Approving = {
      fingerprint,
      grant:
        grant && terms && 'terms' in terms
          ? { terms: terms.terms, seen: grant.now && seenOf(grant.now) }
          : null,
    };
    void run('批准', async () => {
      try {
        await api('POST', `${url}/approve`, { body });
      } finally {
        await refresh();
      }
    });
  };
  const needsBudget = approval.kind !== 'cancel' && limitCents === null;
  const isShort = approval.kind !== 'cancel' && leftCents !== null && leftCents < 0;
  const disabled = busy || changes.length > 0 || needsBudget || isShort || wrong !== '';
  const label = `${approveLabel(approval)}${describeGrant(terms && 'terms' in terms ? terms.terms : null)}`;
  return (
    <>
      <Repeats approval={approval} />
      {needsBudget ? (
        <BudgetMissing workId={work.id} onSaved={refresh} />
      ) : isShort ? (
        <Notice tone="warning">
          <p>
            超过了这部作品的预算上限 {formatYuan(limitCents ?? 0)}，还差 {formatYuan(-leftCents)}。
            <Link to={`/works/${work.id}`}>去作品设置里改上限</Link>，改好这里就能点。
          </p>
        </Notice>
      ) : (
        leftCents !== null && (
          <p className="approval-left">
            批准之后，这部作品还能花 <strong>{formatYuan(leftCents)}</strong>（上限{' '}
            {formatYuan(limitCents ?? 0)}）
          </p>
        )
      )}
      {isAdmin && !needsBudget && approval.kind !== 'cancel' && (
        <Grant
          workName={work.name}
          current={current}
          isReady={allowances !== null}
          grant={grant}
          onChange={setGrant}
        />
      )}
      <Problem text={wrong || problem} />
      <PriceHold
        offer={{
          text: label,
          items: [id, fingerprint],
          isReal: !free,
          // 只有顺手给的额度是在这里选的，这一份本身变了都要停。
          isPicked: false,
          choice: JSON.stringify(grant),
          facts: { approval: { name: '这一份', value: fingerprint } },
        }}
      >
        <div className="approval-actions">
          <Button
            variant={free ? 'primary' : 'paid'}
            size="large"
            icon={free ? Check : Wallet}
            disabled={disabled}
            onClick={approve}
          >
            {label}
          </Button>
          <Button size="large" disabled={busy} onClick={() => setDeclining(true)}>
            不批准…
          </Button>
        </div>
      </PriceHold>
      <Modal open={isDeclining} onClose={() => setDeclining(false)} title="不批准这一份">
        <Declining url={url} refresh={refresh} onClose={() => setDeclining(false)} />
      </Modal>
    </>
  );
}

interface Granting {
  draft: AllowanceDraft;
  /** 选的时候这部作品已经有的那一笔。没有为 null。 */
  now: Allowance | null;
}
const keyOfSeen = (now: Allowance | null) => JSON.stringify(now && seenOf(now));

/** 只批准这一次，或者顺手给这部作品一笔额度。 */
function Grant({
  workName,
  current,
  isReady,
  grant,
  onChange,
}: {
  workName: string;
  current: Allowance | null;
  /** 知道现在有没有额度了，才能选。 */
  isReady: boolean;
  grant: Granting | null;
  onChange: (grant: Granting | null) => void;
}) {
  const name = useId();
  return (
    <fieldset className="panel approval-grant">
      <legend className="visually-hidden">只批准这一次，还是顺手给一笔额度</legend>
      <label className="choice">
        <input type="radio" name={name} checked={!grant} onChange={() => onChange(null)} />
        <span>只批准这一次</span>
      </label>
      <label className="choice">
        <input
          type="radio"
          name={name}
          checked={!!grant}
          disabled={!isReady}
          onChange={() => onChange({ draft: draftToAdd(current), now: current })}
        />
        <span>
          {current
            ? `批准，并在《${workName}》的额度上再加一笔`
            : `批准，并给《${workName}》一笔额度`}
          <span className="hint">
            额度以内它直接花，每次告诉你还剩多少；用完再来问。随时能收回，不会超过这部作品的上限。
          </span>
        </span>
      </label>
      {grant && (
        <>
          <AllowanceFields
            draft={grant.draft}
            onChange={(draft) => onChange({ ...grant, draft })}
            label={grant.now ? '再加多少（元）' : '给多少（元）'}
          />
          {grant.now && <Added now={grant.now} draft={grant.draft} />}
        </>
      )}
    </fieldset>
  );
}

/** 加上之后一共多少、到哪天。期限和勾选和原来不一样时，写明从什么改成什么。 */
function Added({ now, draft }: { now: Allowance; draft: AllowanceDraft }) {
  const parsed = termsOf(draft, now);
  if ('problem' in parsed) return null;
  const { cents, expiresAt, includesFree } = parsed.terms;
  const changes = [
    expiresAt !== now.expiresAt &&
      `期限从“${describeUntil(now)}”改成“${describeUntil({ expiresAt })}”`,
    includesFree !== now.includesFree &&
      `用你自己的机器，从${now.includesFree ? '不用问' : '要问'}改成${includesFree ? '不用问' : '要问'}`,
  ].filter((change) => change !== false);
  return (
    <div className="approval-added" role="status">
      <p>
        现在一共 {formatYuan(now.limitCents)}，还能花 {formatYuan(now.leftCents)}。加上之后一共{' '}
        <strong>{formatYuan(now.limitCents + cents)}</strong>，{describeUntil({ expiresAt })}。
      </p>
      {changes.map((change) => (
        <p key={change} className="warning-text">
          {change}，原来剩下的也一样。
        </p>
      ))}
    </div>
  );
}

const describeGrant = (terms: AllowanceTerms | null): string => {
  if (!terms) return '';
  return terms.cents > 0 ? `，再给 ${formatYuan(terms.cents)}额度` : '，以后用自己的机器不用问';
};

function Declining({
  url,
  refresh,
  onClose,
}: {
  url: string;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const { run, busy, problem } = useAction();
  useUnsaved(reason.trim() !== '' && !busy);
  const decline = () =>
    void run('记下不批准', async () => {
      try {
        await api('POST', `${url}/decline`, { body: { reason } });
        onClose();
      } finally {
        await refresh();
      }
    });
  return (
    <>
      <TextArea
        label="为什么，或者想怎么改（可以不写）"
        hint="agent 看得到，会照着改。"
        value={reason}
        onChange={setReason}
        maxLength={300}
        rows={3}
        data-first-focus
      />
      <Problem text={problem} />
      <div className="dialog-actions">
        <Button onClick={onClose}>再想想</Button>
        <Button variant="primary" disabled={busy} onClick={decline}>
          不批准
        </Button>
      </div>
    </>
  );
}

/** 这部作品还有哪几份等着，最近批准过什么。 */
function Recent({ workId, except }: { workId: string; except: string }) {
  const { data, failed, retry } = useBackground<ApprovalList>(
    `/api/approvals?workId=${encodeURIComponent(workId)}`,
    changesInWork(workId, 'agent'),
  );
  const others = data?.pending.filter(({ id }) => id !== except) ?? [];
  const recent = data?.recent.filter(({ id }) => id !== except).slice(0, 5) ?? [];
  const [next] = others;
  return (
    <>
      {failed && <NotLoaded what="别的几份" onRetry={retry} />}
      {next && (
        <Panel title={`还有 ${others.length} 份等你批准`}>
          <ApprovalLinks approvals={others} />
          <ButtonLink to={approvalPath(next.id)} size="small">
            看下一份
          </ButtonLink>
        </Panel>
      )}
      {recent.length > 0 && (
        <Panel title="最近的">
          <ApprovalLinks approvals={recent} />
        </Panel>
      )}
    </>
  );
}
