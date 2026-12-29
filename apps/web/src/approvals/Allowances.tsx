import {
  type AgentUnfinished,
  type Allowance,
  type AllowanceInput,
  seenOf,
  type Work,
} from '@green-fruit/shared';
import { PiggyBank } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { UnfinishedJobs, unfinishedUrl } from '../agent/UnfinishedJobs.tsx';
import { ApiFailure, api } from '../api.ts';
import { formatYuan } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { useSession } from '../session.tsx';
import { useBackground } from '../shell/background.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Checkbox, TextField } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { Select } from '../ui/Select.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { useAction } from '../useAction.ts';
import { changesOf } from '../useKeepFresh.ts';
import {
  type AllowanceDraft,
  describeUntil,
  draftOf,
  EMPTY_DRAFT,
  termsOf,
  today,
} from './allowance-draft.ts';

export const ALLOWANCES_URL = '/api/allowances';
export const AFFECTS = changesOf('agent', 'works', 'jobs');

/** 正在给或者改的是哪一笔。seen 是打开时看到的，没有为 null。 */
interface Editing {
  work: { id: string; name: string } | null;
  seen: Allowance | null;
}

/** 给一部作品的额度，或者全部作品的。能看还剩多少，给、改、收回。 */
export function Allowances({ work }: { work?: { id: string; name: string } }) {
  const { data, failed, retry } = useBackground<Allowance[]>(ALLOWANCES_URL, AFFECTS);
  const isAdmin = useSession().user.role === 'admin';
  const [editing, setEditing] = useState<Editing | null>(null);
  /** 刚收回的。那一笔不见了，还会照常扣费的几个要留着说明。 */
  const [ended, setEnded] = useState<Allowance['work'][]>([]);
  const shown = data?.filter((one) => !work || one.work.id === work.id) ?? [];
  const canAdd = isAdmin && data !== null && (!work || shown.length === 0);
  return (
    <Panel title="额度" aria-label="额度" className="allowances">
      {failed && <NotLoaded what="额度" onRetry={retry} />}
      {data && shown.length === 0 && (
        <p className="muted">{work ? '没有给过。' : '都没有给过。'}每次花真钱都要你批准。</p>
      )}
      {shown.map((allowance) => (
        <Item
          key={allowance.id}
          allowance={allowance}
          showWork={!work}
          canEdit={isAdmin}
          onEdit={() => setEditing({ work: allowance.work, seen: allowance })}
          onEnded={() => {
            setEnded((before) => [
              ...before.filter(({ id }) => id !== allowance.work.id),
              allowance.work,
            ]);
            retry();
          }}
        />
      ))}
      {ended.map((one) => (
        <UnfinishedJobs key={one.id} work={one} />
      ))}
      {canAdd && (
        <Button
          size="small"
          icon={PiggyBank}
          onClick={() => setEditing({ work: work ?? null, seen: null })}
        >
          给一笔额度…
        </Button>
      )}
      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.seen ? '改额度' : '给一笔额度'}
      >
        {editing && (
          <Form
            {...editing}
            onDone={() => {
              setEditing(null);
              retry();
            }}
          />
        )}
      </Modal>
    </Panel>
  );
}

function Item({
  allowance,
  showWork,
  canEdit,
  onEdit,
  onEnded,
}: {
  allowance: Allowance;
  showWork: boolean;
  canEdit: boolean;
  onEdit: () => void;
  onEnded: () => void;
}) {
  const { work, limitCents, usedCents, leftCents, isCappedByBudget, includesFree, busyJobs } =
    allowance;
  const { run, busy, problem } = useAction();
  const confirm = useConfirm();
  const takeBack = async () => {
    await run('收回', async () => {
      const { unsent, sent } = await api<AgentUnfinished>('GET', unfinishedUrl(work.id));
      const left = [unsent, sent].reduce((sum, { jobs }) => sum + jobs, 0);
      const isSure = await confirm({
        title: `收回《${work.name}》的额度吗？`,
        body: `收回之后，每次花真钱都要你批准。${
          left > 0
            ? `已经提交的 ${left} 个照常做、照常扣费；收回之后，还没交给供应商的 ${unsent.jobs} 个可以在这里一起取消。`
            : ''
        }`,
        confirm: '收回',
      });
      if (!isSure) return;
      await api('DELETE', `/api/works/${work.id}/allowance`);
      onEnded();
    });
  };
  return (
    <div className="allowance">
      {showWork && <strong>《{work.name}》</strong>}
      {limitCents > 0 && (
        <p>
          还能花 <b>{formatYuan(leftCents)}</b>
          <span className="muted">
            {isCappedByBudget
              ? `，因为作品的预算只剩这么多（额度一共 ${formatYuan(limitCents)}）`
              : `，一共 ${formatYuan(limitCents)}，用掉 ${formatYuan(usedCents)}`}
          </span>
        </p>
      )}
      <p className="muted">
        {describeUntil(allowance)}
        {includesFree ? '；用你自己的机器不用问' : ''}
      </p>
      {busyJobs > 0 && (
        <Notice tone="warning">
          <p>
            有 {busyJobs} 张图因为供应商太忙没有收，可能扣过费，按最坏的占着
            {usedCents > limitCents && '，所以用掉的超过了给的'}。
            <Link to={`/works/${work.id}/jobs`}>处理好</Link>之前，不再从额度里花新的。
          </p>
        </Notice>
      )}
      {canEdit && (
        <div className="actions">
          <Button size="small" disabled={busy} onClick={onEdit}>
            改
          </Button>
          <Button size="small" disabled={busy} onClick={() => void takeBack()}>
            收回
          </Button>
        </div>
      )}
      <Problem text={problem} />
    </div>
  );
}

function Form({ work, seen, onDone }: Editing & { onDone: () => void }) {
  const [saved] = useState(() => (seen ? draftOf(seen) : EMPTY_DRAFT));
  const [draft, setDraft] = useState(saved);
  const [workId, setWorkId] = useState(work?.id ?? '');
  /** 照着哪一笔改。别处改过的，看过新的之后照新的。 */
  const [basis, setBasis] = useState(seen);
  const [invalid, setInvalid] = useState('');
  const { run, busy, problem } = useAction();
  useUnsaved(!busy && JSON.stringify(draft) !== JSON.stringify(saved));
  const save = () => {
    const parsed = termsOf(draft, basis);
    const wrong = !workId ? '请选择给哪部作品' : 'problem' in parsed ? parsed.problem : '';
    setInvalid(wrong);
    if (wrong || 'problem' in parsed) return;
    const body: AllowanceInput = {
      terms: parsed.terms,
      seen: basis && seenOf(basis),
    };
    void run('保存', async () => {
      try {
        await api('POST', `/api/works/${workId}/allowance`, { body });
      } catch (error) {
        if (error instanceof ApiFailure && error.code === 'version_conflict') {
          setBasis(error.latest as Allowance | null);
        }
        throw error;
      }
      onDone();
    });
  };
  return (
    <div className="allowance-form">
      <p className="muted">
        额度以内的真实花费，agent
        直接提交，每次告诉你还剩多少；不够付一整笔时再来问你。随时能改、能收回，不会超过作品的预算上限。
      </p>
      {!work && <WorkSelect value={workId} onChange={setWorkId} />}
      {basis && (
        <p>
          现在一共 {formatYuan(basis.limitCents)}，已经用掉 {formatYuan(basis.usedCents)}
          。下面填的是总数，用掉的也算在里面。
        </p>
      )}
      <AllowanceFields draft={draft} onChange={setDraft} label="一共多少（元）" />
      <Problem text={invalid || problem} />
      <div className="dialog-actions">
        <Button variant="primary" disabled={busy} onClick={save}>
          {basis ? '保存' : '给额度'}
        </Button>
      </div>
    </div>
  );
}

function WorkSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { data, failed, retry } = useBackground<Work[]>('/api/works', changesOf('works'));
  if (!data) return failed ? <NotLoaded what="有哪些作品" onRetry={retry} /> : null;
  return (
    <Select
      label="给哪部作品"
      value={value}
      options={[
        { value: '', label: '请选择' },
        ...data.map(({ id, name }) => ({ value: id, label: name })),
      ]}
      onChange={onChange}
    />
  );
}

/** 多少钱，到哪天，自己部署的要不要问。批准页上顺手给的也用它。 */
export function AllowanceFields({
  draft,
  label,
  onChange,
}: {
  draft: AllowanceDraft;
  label: string;
  onChange: (draft: AllowanceDraft) => void;
}) {
  return (
    <div className="allowance-fields">
      <TextField
        label={label}
        inputMode="decimal"
        value={draft.yuan}
        onChange={(yuan) => onChange({ ...draft, yuan })}
      />
      <TextField
        label="到哪天为止（不填就一直有效）"
        type="date"
        min={today()}
        value={draft.until}
        onChange={(until) => onChange({ ...draft, until })}
      />
      <Checkbox
        checked={draft.includesFree}
        onChange={(includesFree) => onChange({ ...draft, includesFree })}
      >
        用我自己部署的模型也不用问（不另外收费）
      </Checkbox>
    </div>
  );
}
