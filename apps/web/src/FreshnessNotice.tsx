import { type ContentChange, type Freshness, mediaUrl } from '@green-fruit/shared';
import { api } from './api.ts';
import { useAction } from './useAction.ts';

/** 候选生成之后，内容有哪些改动。可以确认“不影响，继续用”，再次改动前不再提示。 */
export function FreshnessNotice({
  jobId,
  freshness,
  onChanged,
}: {
  jobId: string;
  freshness: Freshness;
  onChanged: () => Promise<void>;
}) {
  const { run, busy, problem } = useAction();
  const { changes, changesFingerprint, accepted, expired } = freshness;
  if (changes.length === 0) return null;
  const summary = [...new Set(changes.map((change) => change.what))].join('；');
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
            <strong>可能过期</strong>：{summary}
          </>
        ) : (
          `生成后改动过（${summary}），${accepted?.by} 确认不影响`
        )}
      </p>
      <details>
        <summary>看改动前后</summary>
        {changes.map((change) => (
          <Change key={`${change.what} ${change.before}`} change={change} />
        ))}
      </details>
      {expired && (
        <div className="actions small">
          <button type="button" disabled={busy} onClick={() => void accept()}>
            改动不影响，继续用
          </button>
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

function Change({ change }: { change: ContentChange }) {
  const sides = [
    { label: '生成时', text: change.before, images: change.beforeImages },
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
