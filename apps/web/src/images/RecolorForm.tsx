import {
  type ImageCandidate,
  type ImageGeneration,
  isPaidModel,
  RECOLOR_COLORS,
  RECOLOR_THINGS,
  type RecolorSubmission,
} from '@green-fruit/shared';
import { Palette, Wallet, X } from 'lucide-react';
import { useState } from 'react';
import { formatPrice, formatYuan } from '../money.ts';
import { PriceHold } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { Segmented, TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { useSubmission } from '../useSubmission.ts';
import { usePayConfirm } from './usePayConfirm.ts';
import { countsOf, modelFacts, unitOf } from './words.ts';

/** 选“自己写”。 */
const OTHER = '另外';

/** 给一张图里的一样东西换颜色，其余不变，得到新的一张。颜色串到别处时用它改回来。 */
export function RecolorForm({
  candidate,
  state,
  url,
  workId,
  stale,
  read,
  onClose,
  onAccepted,
}: {
  candidate: ImageCandidate;
  state: ImageGeneration;
  url: string;
  workId: string;
  stale: string;
  read: () => Promise<boolean>;
  onClose: () => void;
  /** 已经交上去了。 */
  onAccepted: () => void;
}) {
  const { model, recolor, budget, jobs } = state;
  const [thing, setThing] = useState('');
  const [color, setColor] = useState('');
  const [count, setCount] = useState('1');
  const { submit, busy, problem, unconfirmed, blocked } = useSubmission(
    `${url}/recolored-images`,
    jobs,
    read,
    onAccepted,
  );
  const confirmPay = usePayConfirm(state, workId);
  const price = formatPrice((recolor?.cents ?? 0) * Number(count), model.simulated, model.free);
  const what = `${model.label}，换颜色 ${count} ${unitOf(candidate.target)}，${price}`;
  if (!recolor) return null;
  const { fingerprint } = recolor;
  const cents = recolor.cents * Number(count);
  const isPaid = isPaidModel(model);

  async function generate() {
    const agreed = await confirmPay({
      cents,
      what: '换颜色',
      risks: candidate.simulated
        ? ['这一张是模拟的图，换了颜色也只能用来走流程，花钱不值得。']
        : [],
    });
    if (!agreed) return;
    const body: Omit<RecolorSubmission, 'requestId'> = {
      ...{ fingerprint, jobId: candidate.jobId, count: Number(count) },
      thing: thing.trim(),
      color: color.trim(),
    };
    await submit(body, { what, isReal: isPaid });
  }

  return (
    <section className="recolor" aria-label="换颜色">
      <header className="section-title">
        <h3>换颜色</h3>
        <span className="muted">
          {candidate.target === 'sheet' ? '三格一起变，别的地方不动。' : '别的地方不动。'}
          得到新的一张，原来的还在
        </span>
      </header>
      <div className="recolor-fields">
        <WordPicker label="给什么换" words={RECOLOR_THINGS} value={thing} onChange={setThing} />
        <WordPicker label="换成什么颜色" words={RECOLOR_COLORS} value={color} onChange={setColor} />
        <Segmented
          label={`一次出几${unitOf(candidate.target)}`}
          value={count}
          options={countsOf(candidate.target)}
          onChange={setCount}
        />
      </div>
      <Problem text={problem} />
      <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
      {recolor.problem && (
        <Notice tone="warning">
          <p>现在不能换颜色：{recolor.problem}。</p>
        </Notice>
      )}
      <PriceHold
        offer={{
          text: busy ? null : what,
          items: [candidate.jobId, model.where],
          isReal: isPaid,
          // 用哪个图片模型不在这里选。
          isPicked: false,
          choice: count,
          facts: modelFacts(state, candidate.target, recolor.cents),
        }}
      >
        <div className="actions">
          <Button
            icon={isPaid ? Wallet : Palette}
            variant={isPaid ? 'paid' : 'primary'}
            disabled={
              busy ||
              blocked ||
              stale !== '' ||
              thing.trim() === '' ||
              color.trim() === '' ||
              recolor.problem !== null ||
              (isPaid && budget.limitCents === null)
            }
            onClick={() => void generate()}
          >
            {isPaid
              ? `花 ${formatYuan(cents)} 换颜色`
              : model.free
                ? '换颜色（不另外计费）'
                : `换颜色，预计 ${formatPrice(cents, true)}`}
          </Button>
          <Button icon={X} variant="quiet" onClick={onClose}>
            收起
          </Button>
          {isPaid && <span className="muted">还在排队的能取消，发出去之后不能</span>}
        </div>
      </PriceHold>
    </section>
  );
}

/** 常用的直接选，列表里没有的自己写。 */
function WordPicker({
  label,
  words,
  value,
  onChange,
}: {
  label: string;
  words: readonly string[];
  value: string;
  onChange: (word: string) => void;
}) {
  const [picked, setPicked] = useState('');
  return (
    <div className="stack">
      <Select
        label={label}
        value={picked}
        options={[
          { value: '', label: '请选择' },
          ...words.map((word) => ({ value: word, label: word })),
          { value: OTHER, label: '列表里没有，自己写' },
        ]}
        onChange={(word) => {
          setPicked(word);
          onChange(word === OTHER ? '' : word);
        }}
      />
      {picked === OTHER && (
        <TextField label={`${label}（自己写）`} value={value} onChange={onChange} maxLength={100} />
      )}
    </div>
  );
}
