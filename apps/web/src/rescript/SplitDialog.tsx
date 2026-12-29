import type { PartialQuote, Rescript } from '@green-fruit/shared';
import { useEffect, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { formatYuan } from '../money.ts';
import { type Offer, PriceHold } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { ModelNotice } from '../script/ModelNotice.tsx';
import { describeEstimate } from '../script/split-job.ts';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { Checkbox } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import type { useSubmission } from '../useSubmission.ts';

export type SplitSubmission = ReturnType<typeof useSubmission>;

/** 交给模型只拆新加的几段：先选哪几处，看过价钱再确认。 */
export function SplitDialog({
  rescript,
  first,
  submission,
  onClose,
}: {
  rescript: Rescript;
  /** 从哪一处点开的，先选上它。没有打开时为 null。 */
  first: string | null;
  submission: SplitSubmission;
  onClose: () => void;
}) {
  return (
    <Modal open={first !== null} onClose={onClose} title="交给模型拆新加的几段">
      {first !== null && (
        <SplitForm rescript={rescript} first={first} submission={submission} onClose={onClose} />
      )}
    </Modal>
  );
}

function SplitForm({
  rescript,
  first,
  submission,
  onClose,
}: {
  rescript: Rescript;
  first: string;
  submission: SplitSubmission;
  onClose: () => void;
}) {
  const added = rescript.plan.changes.filter((change) => change.kind === 'added');
  const [chosen, setChosen] = useState<string[]>([first]);
  const [quote, setQuote] = useState<PartialQuote | null>(null);
  const [problem, setProblem] = useState('');
  /** 提交过几次。没有交成的，多半是价格或模型变了，要重新报价。 */
  const [tries, setTries] = useState(0);
  const paragraphs = added
    .filter((change) => chosen.includes(change.key))
    .flatMap((change) => change.next)
    .sort((a, b) => a - b);
  const wanted = paragraphs.join(',');
  const { id } = rescript.next;
  const { busy, blocked, unconfirmed } = submission;
  // 提交过之后重新读到的任务不同，要重新报价。
  const lastJobId = rescript.split.job?.id ?? null;
  // 已经提交好了，进展写在那几处上。
  const [openedWith] = useState(lastJobId);
  useEffect(() => {
    if (lastJobId !== openedWith) onClose();
  }, [lastJobId, openedWith, onClose]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 段落写在 wanted 里
  useEffect(() => {
    setQuote(null);
    setProblem('');
    if (paragraphs.length === 0) return;
    const controller = new AbortController();
    api<PartialQuote>('POST', `/api/script-episodes/${id}/partial-quote`, {
      body: { paragraphs },
      signal: controller.signal,
    }).then(setQuote, (error) => {
      if (controller.signal.aborted) return;
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(`没有读到价钱：${error.message}`);
    });
    return () => controller.abort();
  }, [wanted, id, lastJobId, tries]);

  const estimate = quote ? describeEstimate(quote.model, [quote]) : '';
  const isPaid = quote !== null && !quote.model.simulated;
  const offer: Offer = {
    text: quote && `用 ${quote.model.modelLabel} 拆 ${paragraphs.length} 段，${estimate}`,
    items: quote?.fingerprint,
    isReal: isPaid,
    // 用哪个模型不在这里选。
    isPicked: false,
    choice: wanted,
    // 单价没有单独写出来，和模型一起比。
    facts: quote
      ? {
          model: {
            name: '语言模型或它的单价',
            value: quote.model.modelLabel,
            basis: quote.model.fingerprint,
          },
        }
      : {},
  };
  async function submit() {
    if (!quote) return;
    const { fingerprint, lastJobId: seen } = quote;
    await submission.submit(
      { fingerprint, lastJobId: seen, paragraphs },
      { what: `拆第 ${paragraphs.join('、')} 段，${estimate}`, isReal: isPaid },
    );
    setTries((now) => now + 1);
  }
  return (
    <div className="modal-body">
      <p>只把选中的段落发给模型，已有的镜头不重新拆。拆好之后先给你看，用不用由你决定。</p>
      {added.length > 1 && (
        <fieldset className="field">
          <legend>拆哪几处</legend>
          {added.map(({ key, next }) => (
            <Checkbox
              key={key}
              checked={chosen.includes(key)}
              onChange={(checked) =>
                setChosen((now) => (checked ? [...now, key] : now.filter((one) => one !== key)))
              }
            >
              第 {next.join('、')} 段：{rescript.next.paragraphs[(next[0] ?? 1) - 1]?.slice(0, 24)}
            </Checkbox>
          ))}
        </fieldset>
      )}
      {quote && (
        <ModelNotice
          model={quote.model}
          agentCanDo={false}
          workId={rescript.work.id}
          scriptEpisodeId={rescript.next.id}
        />
      )}
      <p role="status">
        {quote
          ? `用 ${quote.model.modelLabel}，拆 ${paragraphs.length} 段，${estimate}。按发出去和收回来的字数算，提交之后不能取消。`
          : paragraphs.length === 0
            ? '请选择要拆的段落'
            : !problem && '正在算价钱…'}
        {quote &&
          isPaid &&
          quote.budget.limitCents !== null &&
          `这部作品的预算上限是 ${formatYuan(quote.budget.limitCents)}。`}
      </p>
      <Problem text={problem || submission.problem} />
      <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
      <PriceHold offer={offer}>
        <div className="dialog-actions">
          <Button onClick={onClose}>先不拆</Button>
          <Button
            variant={isPaid ? 'paid' : 'primary'}
            disabled={!quote || quote.model.problem !== null || busy || blocked}
            onClick={() => void submit()}
          >
            {isPaid && quote?.estimatedCents !== null && quote
              ? `拆，约 ${formatYuan(quote.estimatedCents ?? 0)}`
              : '开始拆'}
          </Button>
        </div>
      </PriceHold>
    </div>
  );
}
