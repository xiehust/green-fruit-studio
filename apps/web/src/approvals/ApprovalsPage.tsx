import type { ApprovalList, ApprovalSummary } from '@green-fruit/shared';
import { ListTodo } from 'lucide-react';
import { Link } from 'react-router';
import { ago, useNow } from '../ago.ts';
import { LoadedView } from '../LoadedView.tsx';
import { approvalPath } from '../links.ts';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { Badge } from '../ui/Badge.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Panel } from '../ui/Panel.tsx';
import { changesOf, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { Allowances } from './Allowances.tsx';
import { describeTotal, lookOf } from './words.ts';
import './approvals.css';

const URL = '/api/approvals';
const AFFECTS = changesOf('agent', 'works');

/** agent 提的、等主人批准的全部，和最近已经有结果的。 */
export function ApprovalsPage() {
  const { state, reload } = useLoad<ApprovalList>(URL);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Lists loaded={loaded} />}
    </LoadedView>
  );
}

function Lists({ loaded }: { loaded: ApprovalList }) {
  const { latest, read, refresh, problem } = useLatest(loaded, URL);
  useKeepFresh(read, AFFECTS, { loaded });
  const { pending, recent } = latest;
  return (
    <Page title="等你批准" narrow>
      <RefreshProblem problem={problem} refresh={refresh} />
      {pending.length === 0 ? (
        <EmptyState icon={ListTodo}>
          没有等你批准的。agent 要花真钱时，会先在这里等你点头；用你自己的机器不收费，不用批准。
        </EmptyState>
      ) : (
        <Panel aria-label="等你批准">
          <ApprovalLinks approvals={pending} />
        </Panel>
      )}
      <Allowances />
      {recent.length > 0 && (
        <Panel title="最近的">
          <ApprovalLinks approvals={recent} />
        </Panel>
      )}
    </Page>
  );
}

export function ApprovalLinks({ approvals }: { approvals: readonly ApprovalSummary[] }) {
  const now = useNow();
  return (
    <ul className="approval-list">
      {approvals.map((approval) => {
        const { id, what, work, agent, createdAt, decidedAt } = approval;
        const { text, tone } = lookOf(approval);
        return (
          <li key={id}>
            <Link to={approvalPath(id)}>
              <span className="approval-what">
                <strong>{what}</strong>
                <span className="muted">
                  《{work.name}》· {agent} · {ago(decidedAt ?? createdAt, now)}
                </span>
              </span>
              <span className="approval-cost">
                <b>{describeTotal(approval)}</b>
                <Badge tone={tone}>{text}</Badge>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
