import type { RegroupedPart, RegroupInput, RegroupPreview } from '@green-fruit/shared';
import { useCallback, useEffect, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { shotsLabel } from '../batch/words.ts';
import { LoadFailure } from '../LoadedView.tsx';
import { formatPrice, formatYuan } from '../money.ts';
import { Problem } from '../Problems.tsx';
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
  const { problems, costs, gains } = preview;
  const isMerging = preview.after.length < preview.before.length;
  return (
    <div className="stack regroup">
      <Prices preview={preview} />
      {problems.length > 0 && (
        <Notice tone="warning">
          <p>
            <strong>现在不能{isMerging ? '合成一段' : '拆开'}：</strong>
          </p>
          <ul>
            {problems.map((text) => (
              <li key={text}>{text}</li>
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
              await api('POST', '/api/segments/regroup', { body: input });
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

const sumOf = (parts: readonly RegroupedPart[]) => parts.reduce((sum, { cents }) => sum + cents, 0);

function Prices({ preview }: { preview: RegroupPreview }) {
  const { before, after, simulated, modelLabel } = preview;
  const saved = sumOf(before) - sumOf(after);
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
                {parts.map(({ shots, seconds, cents }) => (
                  <p key={shots[0]?.id}>
                    {shotsLabel(shots)}：{seconds} 秒，{formatYuan(cents)}
                  </p>
                ))}
              </td>
              <td className="nowrap">{formatPrice(sumOf(parts), simulated)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        <strong>
          {saved > 0
            ? `每轮省 ${formatYuan(saved)}。`
            : saved < 0
              ? `每轮多花 ${formatYuan(-saved)}。`
              : '价格一样，不省钱。'}
        </strong>
        <span className="muted">
          {modelLabel && `按 ${modelLabel} 算，`}这一步本身不花钱，也不会自动生成。
        </span>
      </p>
    </>
  );
}
