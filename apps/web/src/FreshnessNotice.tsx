import { type ContentChange, type Freshness, mediaUrl } from '@green-fruit/shared';
import type { ReactNode } from 'react';
import { api } from './api.ts';
import { useAction } from './useAction.ts';

const describe = (changes: ContentChange[]) =>
  [...new Set(changes.map((change) => change.what))].join('；');
/** 一句话说明改了什么。以前确认过的，只说确认之后又改了什么。 */
export const summarizeChanges = ({ changes, since }: Freshness) =>
  since && since.changes.length > 0
    ? `${since.by} 上次确认不影响之后，又改了：${describe(since.changes)}`
    : describe(changes);

/**
 * 候选生成之后，内容有哪些改动。没影响就确认“继续用”，再次改动前不再提示；
 * 有影响时怎么重做，配音和视频不一样，由 children 给出。
 */
export function FreshnessNotice({
  jobId,
  freshness,
  onChanged,
  children,
}: {
  jobId: string;
  freshness: Freshness;
  onChanged: () => Promise<void>;
  /** 有影响时的做法。 */
  children?: ReactNode;
}) {
  const { run, busy, problem } = useAction();
  const { changes, changesFingerprint, accepted, since, expired } = freshness;
  if (changes.length === 0) return null;
  const accept = () =>
    run('确认', async () => {
      try {
        await api('POST', `/api/jobs/${jobId}/accept-changes`, {
          body: { fingerprint: changesFingerprint },
        });
      } finally {
        await onChanged();
      }
    });
  return (
    <div className={expired ? 'notice warning' : 'muted'}>
      <p>
        {expired ? (
          <>
            <strong>可能过期</strong>：{summarizeChanges(freshness)}
          </>
        ) : (
          `生成后改动过（${describe(changes)}），${accepted?.by} 确认不影响`
        )}
      </p>
      <details>
        <summary>看改动前后</summary>
        {since && since.changes.length > 0 && (
          <>
            <p>上次确认之后：</p>
            {since.changes.map((change) => (
              <Change key={`${change.what} ${change.before}`} change={change} from="上次确认时" />
            ))}
            <p>生成之后的全部改动：</p>
          </>
        )}
        {changes.map((change) => (
          <Change key={`${change.what} ${change.before}`} change={change} from="生成时" />
        ))}
      </details>
      {expired && (
        <div className="actions small">
          <button type="button" disabled={busy} onClick={() => void accept()}>
            没影响，继续用
          </button>
          {children}
        </div>
      )}
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

function Change({ change, from }: { change: ContentChange; from: string }) {
  const sides = [
    { label: from, text: change.before, images: change.beforeImages },
    { label: '现在', text: change.after, images: change.afterImages },
  ];
  return (
    <section className="change">
      <strong>{change.what}</strong>
      <dl>
        {sides.map(({ label, text, images = [] }) => (
          <div key={label} className="pair">
            <dt>{label}</dt>
            <dd>
              {text || (images.length === 0 && '（空）')}
              {images.map((id) => (
                <img
                  key={id}
                  className="change-image"
                  src={mediaUrl(id)}
                  alt={`${label}的参考图`}
                />
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
