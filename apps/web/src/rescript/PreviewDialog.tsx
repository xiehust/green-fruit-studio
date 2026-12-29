import type { RescriptDecision, RescriptPreview } from '@green-fruit/shared';
import { useEffect, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Summary } from './Summary.tsx';
import { countSummary } from './words.ts';

/** 确认之前看清楚会改什么：改哪些镜头、几个结果会过期、大约多少钱。 */
export function PreviewDialog({
  episodeId,
  scriptEpisodeId,
  seen,
  decisions,
  onClose,
  onChanged,
  onDone,
}: {
  episodeId: string;
  scriptEpisodeId: string;
  /** 决定时看的那份对照。 */
  seen: string;
  /** 没有打开时为 null。 */
  decisions: RescriptDecision[] | null;
  onClose: () => void;
  /** 这一集刚在别处变过，一处都没有改。 */
  onChanged: (reason: string) => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open={decisions !== null}
      onClose={() => {
        // 正在改的时候不能关，否则看不到结果。
        if (!busy) onClose();
      }}
      title="确认之前，看一遍会改什么"
      wide
    >
      {decisions && (
        <Preview
          url={`/api/episodes/${episodeId}/rescript`}
          scriptEpisodeId={scriptEpisodeId}
          seen={seen}
          decisions={decisions}
          busy={busy}
          onBusy={setBusy}
          onClose={onClose}
          onChanged={onChanged}
          onDone={onDone}
        />
      )}
    </Modal>
  );
}

function Preview({
  url,
  scriptEpisodeId,
  seen,
  decisions,
  busy,
  onBusy,
  onClose,
  onChanged,
  onDone,
}: {
  url: string;
  scriptEpisodeId: string;
  seen: string;
  decisions: RescriptDecision[];
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  onChanged: (reason: string) => void;
  onDone: () => void;
}) {
  const [preview, setPreview] = useState<RescriptPreview | null>(null);
  const [problem, setProblem] = useState('');
  // 没收到回答时编号不变，再点一次不会改两遍。
  const [requestId] = useState(() => crypto.randomUUID());
  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    const controller = new AbortController();
    api<RescriptPreview>('POST', `${url}/preview`, {
      body: { scriptEpisodeId, decisions, seen },
      signal: controller.signal,
    }).then(setPreview, (error) => {
      if (controller.signal.aborted) return;
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) setProblem(`没有算出来：${error.message}`);
      else changed.current(`还不能确认：${error.message}`);
    });
    return () => controller.abort();
  }, [url, scriptEpisodeId, seen, decisions]);

  async function confirm() {
    if (!preview) return;
    onBusy(true);
    setProblem('');
    try {
      await api('POST', url, {
        body: { requestId, scriptEpisodeId, decisions, fingerprint: preview.fingerprint },
      });
      onBusy(false);
      onDone();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      onBusy(false);
      if (error.uncertain) {
        setProblem(`不确定有没有改好，请再点一次“全部改好”，不会改两遍：${error.message}`);
      } else onChanged(error.message);
    }
  }
  return (
    <div className="modal-body" aria-busy={busy}>
      {preview ? (
        <>
          <p>
            <strong>{countSummary(preview.summary)}。</strong>
            确认本身不花钱，也不会自动重做；一次全部改好，中途出错就一处都不改。
          </p>
          <Summary summary={preview.summary} />
          {preview.actions.length > 0 && (
            <section className="rescript-actions" aria-label="合起来的动作">
              <h3>有几处要改的动作，合起来是这样</h3>
              {preview.actions.map(({ shotId, number, after }) => (
                <p key={shotId}>
                  <span className="muted">镜头 {number}：</span>
                  {after}
                </p>
              ))}
            </section>
          )}
          <p className="muted">
            确认之后，只要这一集没有再改过、新镜头也没有生成过，就能整个撤销。新建的角色和地点会留着。
          </p>
        </>
      ) : (
        !problem && (
          <p role="status" className="muted">
            正在算会改哪些…
          </p>
        )
      )}
      <Problem text={problem} />
      <div className="dialog-actions">
        <Button disabled={busy} onClick={onClose}>
          回去再看看
        </Button>
        <Button variant="primary" disabled={!preview || busy} onClick={() => void confirm()}>
          全部改好
        </Button>
      </div>
    </div>
  );
}
