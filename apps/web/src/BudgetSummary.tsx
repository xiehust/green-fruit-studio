import { type Budget, spentCents, type Work } from '@green-fruit/shared';
import { useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure, api, noticeWrite } from './api.ts';
import { formatBudget, parseBudget } from './budget.ts';
import { formatYuan, SIMULATED_NOTE } from './money.ts';
import { Problem } from './Problems.tsx';
import { useSession } from './session.tsx';
import { Button } from './ui/Button.tsx';
import { TextField } from './ui/Field.tsx';
import { useLocked } from './ui/locked.ts';
import { Notice } from './ui/Notice.tsx';
import { Meter } from './ui/Progress.tsx';
import { notify } from './ui/Toast.tsx';
import { useUnsaved } from './unsaved.tsx';
import { useAction } from './useAction.ts';

/**
 * 要做的里面有收费的，又没有预算上限。只放在这样的地方：用自己的机器和模拟的不收费，不用填，不能拿它去拦。能改的人
 * 当场就能填，存好之后原来的按钮直接能用，不用离开页面。
 */
export function BudgetMissing({
  workId,
  paid,
  onSaved,
}: {
  workId: string;
  /** 收费的是哪几个，例如“镜头 2 的视频（MAGI-2）”，后面接“是收费的”。 */
  paid: string;
  /** 存好之后重新读取。页面自己会在写过之后刷新的，不用写。 */
  onSaved?: (() => unknown) | undefined;
}) {
  const isAdmin = useSession().user.role === 'admin';
  // 作品归档了，反正不能生成。
  const isLocked = useLocked(false);
  if (isLocked) return null;
  if (isAdmin) return <BudgetField workId={workId} paid={paid} onSaved={onSaved} />;
  return (
    <Notice tone="warning">
      <p>
        {describeMissing(paid)}
        <Link to={`/works/${workId}`}>去作品设置里填写</Link>
      </p>
    </Notice>
  );
}

const describeMissing = (paid: string) =>
  `${paid}是收费的，要先设置这部作品的预算上限才能提交。用自己的机器和模拟的不收费，不用设。`;

/** 不用 form：有的地方外面已经是一个表单，表单里不能再放表单。 */
function BudgetField({
  workId,
  paid,
  onSaved,
}: {
  workId: string;
  paid: string;
  onSaved: (() => unknown) | undefined;
}) {
  const [yuan, setYuan] = useState('');
  const [invalid, setInvalid] = useState('');
  const { run, busy, problem } = useAction();
  useUnsaved(yuan.trim() !== '');
  async function save() {
    if (busy) return;
    const budget = parseBudget(yuan);
    const wrong =
      'problem' in budget ? budget.problem : budget.cents === null ? '请先填写金额' : '';
    setInvalid(wrong);
    if ('problem' in budget || budget.cents === null) return;
    const { cents } = budget;
    await run('保存', async () => {
      const saved = await setMissingBudget(workId, cents);
      await onSaved?.();
      notify(
        saved === cents
          ? `预算上限设好了：${formatBudget(cents)}`
          : `别人刚设好了预算上限：${formatBudget(saved)}，没有改动它`,
      );
    });
  }
  return (
    <Notice tone="warning" label="设置预算上限">
      <p>{describeMissing(paid)}</p>
      <div className="budget-field">
        <TextField
          label="预算上限（元）"
          value={yuan}
          onChange={setYuan}
          inputMode="decimal"
          placeholder="例如 300"
          onKeyDown={(event) => {
            // 输入法选字时的回车不算。
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void save();
          }}
        />
        {/* 旁边常常还有别的“保存”，读屏软件要分得清。 */}
        <Button aria-label="保存预算上限" disabled={busy} onClick={() => void save()}>
          保存
        </Button>
      </div>
      <p className="muted">这是最多能花多少，存好不会马上花钱。以后可以在作品设置里改。</p>
      <Problem text={invalid || problem} />
    </Notice>
  );
}

/** 只在还没有预算时写进去，返回现在的预算。别人已经设好的不动。 */
async function setMissingBudget(workId: string, budgetLimitCents: number): Promise<number | null> {
  const url = `/api/works/${workId}`;
  let work = await api<Work>('GET', url);
  if (work.budgetLimitCents !== null) noticeWrite();
  while (work.budgetLimitCents === null) {
    const { version } = work;
    const body = { version, saveId: crypto.randomUUID(), budgetLimitCents };
    try {
      work = await api<Work>('PATCH', url, { body });
    } catch (error) {
      if (!(error instanceof ApiFailure && error.code === 'version_conflict')) throw error;
      work = error.latest as Work;
    }
  }
  return work.budgetLimitCents;
}

/** 预算用了多少、还剩多少。模拟和真实分开显示，互不占用。没有设上限的，只写花过多少。 */
export function BudgetSummary({
  budget,
  real: isReal,
}: {
  budget: Budget;
  /** 接下来花的是真实的还是模拟的，只写那一种。不填就写花过的。 */
  real?: boolean;
}) {
  const { limitCents, spending } = budget;
  const { simulated, real } = spending;
  const showReal = isReal ?? spentCents(real) > 0;
  const rows = [
    ...(showReal ? [{ label: '真实花费', spent: real }] : []),
    ...(isReal ? [] : [{ label: `花费（${SIMULATED_NOTE}）`, spent: simulated }]),
  ];
  return (
    <div className="budget">
      {rows.map(({ label, spent }) => {
        const used = spentCents(spent);
        if (limitCents === null) {
          return (
            <p key={label}>
              {label}：已花 {formatYuan(spent.settledCents)}，占用 {formatYuan(spent.reservedCents)}
            </p>
          );
        }
        const left = formatYuan(Math.max(0, limitCents - used));
        return (
          <div key={label} className="budget-row">
            <p>
              {label}：已花 {formatYuan(spent.settledCents)}，占用 {formatYuan(spent.reservedCents)}
              ，上限 {formatYuan(limitCents)}，还能用 <strong>{left}</strong>
            </p>
            <Meter
              label={label}
              value={used}
              max={limitCents}
              valueText={`${formatYuan(used)}，上限 ${formatYuan(limitCents)}`}
              full={used >= limitCents}
            />
          </div>
        );
      })}
      {limitCents === null && (
        <p className="muted">
          没有设置预算上限。用自己的机器和模拟的不收费，不用设；要用收费的模型，先在作品设置里填。
        </p>
      )}
    </div>
  );
}
