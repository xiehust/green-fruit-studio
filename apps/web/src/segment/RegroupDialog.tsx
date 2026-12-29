import {
  type Billing,
  billingOf,
  type RecordsPlace,
  type RegroupedPart,
  type RegroupInput,
  type RegroupPreview,
} from '@green-fruit/shared';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { shotsLabel } from '../batch/words.ts';
import { LoadFailure } from '../LoadedView.tsx';
import { recordsLink } from '../links.ts';
import { formatPrice, formatYuan } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { usePlace } from '../shell/place.tsx';
import { Button } from '../ui/Button.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useAction } from '../useAction.ts';

/**
 * 几个镜头合成一段，或者拆开。先写明省多少、有什么代价，确认了才改。不花钱，也不删除候选。
 * input 用 mergeInput、splitInput 得到。
 */
export function RegroupDialog({
  open,
  title,
  input,
  onClose,
  onDone,
}: {
  open: boolean;
  /** 例如“镜头 3、4 合成一段”。 */
  title: string;
  input: RegroupInput;
  onClose: () => void;
  /** 改好了，页面要重新读取。 */
  onDone: () => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} wide>
      {open && <Content title={title} input={input} onClose={onClose} onDone={onDone} />}
    </Modal>
  );
}

function Content({
  title,
  input,
  onClose,
  onDone,
}: {
  title: string;
  input: RegroupInput;
  onClose: () => void;
  onDone: () => void;
}) {
  const [preview, setPreview] = useState<RegroupPreview | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const { run, busy, problem } = useAction();
  const body = JSON.stringify(input);
  const read = useCallback(
    async (signal?: AbortSignal) => {
      setFailure(null);
      try {
        const url = '/api/segments/regroup/preview';
        const options = { body: JSON.parse(body), isRead: true, ...(signal ? { signal } : {}) };
        const found = await api<RegroupPreview>('POST', url, options);
        if (!signal?.aborted) setPreview(found);
      } catch (error) {
        if (!(error instanceof ApiFailure)) throw error;
        if (!signal?.aborted) setFailure(error);
      }
    },
    [body],
  );
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [read]);
  if (failure) return <LoadFailure failure={failure} reload={() => void read()} />;
  if (!preview) return <p className="loading">正在看会有什么变化…</p>;
  const { problems, turnsReal, costs, gains } = preview;
  const isMerging = preview.after.length < preview.before.length;
  return (
    <div className="stack regroup">
      <Prices preview={preview} />
      {turnsReal.length > 0 && (
        <Notice tone="warning" label="会变成真的花钱">
          {turnsReal.map((text) => (
            <p key={text}>
              <strong>{text}</strong>
            </p>
          ))}
        </Notice>
      )}
      {problems.length > 0 && (
        <Notice tone="warning">
          <p>
            <strong>现在不能{isMerging ? '合成一段' : '拆开'}：</strong>
          </p>
          <ul>
            {problems.map(({ text, place }) => (
              <li key={text}>
                {text}
                {place && (
                  <>
                    {' '}
                    <RecordsLink place={place} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {gains.length > 0 && (
        <ul className="regroup-points">
          {gains.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      {costs.length > 0 && (
        <>
          <h3>要注意</h3>
          <ul className="regroup-points">
            {costs.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </>
      )}
      <Problem text={problem} />
      <div className="dialog-actions">
        <Button onClick={onClose}>先不改</Button>
        <Button
          variant="primary"
          disabled={busy || problems.length > 0}
          data-first-focus
          onClick={() =>
            void run(isMerging ? '合成一段' : '拆开', async () => {
              await api('POST', '/api/segments/regroup', { body: input }).catch((error) => {
                // 看过之后刚变了。重新读，写明现在为什么不能、去哪里处理。
                void read();
                throw error;
              });
              onClose();
              onDone();
            })
          }
        >
          {title}
        </Button>
      </div>
    </div>
  );
}

function RecordsLink({ place }: { place: RecordsPlace }) {
  const { workId } = usePlace();
  if (!workId) return null;
  const { to, text } = recordsLink(workId, place);
  return <Link to={to}>{text}</Link>;
}

const sumOf = (parts: readonly RegroupedPart[]) => parts.reduce((sum, { cents }) => sum + cents, 0);

const BILLINGS: readonly Billing[] = ['paid', 'free', 'simulated'];
/** 花钱的、不另外计费的和模拟的分开写，不加在一起。 */
const describeSum = (parts: readonly RegroupedPart[]) =>
  BILLINGS.flatMap((billing) => {
    const own = parts.filter((one) => billingOf(one) === billing);
    return own.length > 0
      ? [formatPrice(sumOf(own), billing === 'simulated', billing === 'free')]
      : [];
  });

/** 改了之后每轮省多少。算钱的办法不同的不能比。 */
function compare({ before, after }: Pick<RegroupPreview, 'before' | 'after'>): string {
  const billings = new Set([...before, ...after].map(billingOf));
  if (billings.size > 1) {
    return billings.has('free')
      ? '有的不另外计费，有的按价格算，不能比较省不省。'
      : '有的是模拟、有的真的花钱，不能比较省不省。';
  }
  if (billings.has('free')) return '用自己部署的模型，不另外计费。';
  const saved = sumOf(before) - sumOf(after);
  if (saved > 0) return `每轮省 ${formatYuan(saved)}。`;
  return saved < 0 ? `每轮多花 ${formatYuan(-saved)}。` : '价格一样，不省钱。';
}

function Prices({ preview: { before, after } }: { preview: RegroupPreview }) {
  const all = [...before, ...after];
  const labels = new Set(all.map(({ modelLabel }) => modelLabel));
  return (
    <>
      <table className="table regroup-prices">
        <thead>
          <tr>
            <th>怎么分</th>
            <th>每次生成</th>
            <th>都出一个候选</th>
          </tr>
        </thead>
        <tbody>
          {[
            { label: '现在', parts: before },
            { label: '改了之后', parts: after },
          ].map(({ label, parts }) => (
            <tr key={label}>
              <td>{label}</td>
              <td>
                {parts.map(({ shots, seconds, cents, modelLabel, free }) => (
                  <p key={shots[0]?.id}>
                    {shotsLabel(shots)}：{seconds} 秒，{free ? '不另外计费' : formatYuan(cents)}
                    {labels.size > 1 && <span className="muted">，{modelLabel}</span>}
                  </p>
                ))}
              </td>
              <td className="nowrap">
                {describeSum(parts).map((text) => (
                  <p key={text}>{text}</p>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        <strong>{compare({ before, after })}</strong>
        <span className="muted">
          {labels.size === 1 && `按 ${[...labels][0]} 算，`}这一步本身不花钱，也不会自动生成。
        </span>
      </p>
    </>
  );
}
