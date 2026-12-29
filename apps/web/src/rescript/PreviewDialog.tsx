import type {
  RecordsPlace,
  Rescript,
  RescriptDecision,
  RescriptPreview,
} from '@green-fruit/shared';
import { useEffect, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Summary } from './Summary.tsx';
import { choiceLabel, countSummary, excerptOf, titleOf } from './words.ts';

/** 确认之前看清楚会改什么：改哪些镜头、几个结果会过期、大约多少钱。 */
export function PreviewDialog({
  decisions,
  ...props
}: Omit<PreviewProps, 'decisions' | 'busy' | 'onBusy' | 'onUncertain'> & {
  /** 没有打开时为 null。 */
  decisions: RescriptDecision[] | null;
}) {
  const [busy, setBusy] = useState(false);
  const isUncertain = useRef(false);
  function close() {
    // 正在改的时候不能关，否则看不到结果。
    if (busy) return;
    props.onClose(isUncertain.current);
    isUncertain.current = false;
  }
  return (
    <Modal open={decisions !== null} onClose={close} title="确认之前，看一遍会改什么" wide>
      {decisions && (
        <Preview
          {...props}
          decisions={decisions}
          busy={busy}
          onBusy={setBusy}
          onClose={close}
          onUncertain={() => {
            isUncertain.current = true;
          }}
        />
      )}
    </Modal>
  );
}

interface PreviewProps {
  /** 决定时看的那份对照。 */
  rescript: Rescript;
  decisions: RescriptDecision[];
  busy: boolean;
  onBusy: (busy: boolean) => void;
  /** isUncertain：确认之后没收到回答，可能已经改好了。 */
  onClose: (isUncertain: boolean) => void;
  onUncertain: () => void;
  /** 去看这一处。 */
  onShow: (key: string) => void;
  /** 对照打开之后别处改过。重新读一遍，返回有没有读到；没有要重新决定的，就接着算。 */
  onStale: () => Promise<boolean>;
  /** 一处都没有改：这一集刚在别处变过，或者还有视频没有结果。place 是能去哪里处理。 */
  onChanged: (reason: string, place: RecordsPlace | null) => void;
  onDone: () => void;
}

function Preview({
  rescript,
  decisions,
  busy,
  onBusy,
  onClose,
  onUncertain,
  onShow,
  onStale,
  onChanged,
  onDone,
}: Omit<PreviewProps, 'onClose'> & { onClose: () => void }) {
  const url = `/api/episodes/${rescript.episode.id}/rescript`;
  const scriptEpisodeId = rescript.next.id;
  const seen = rescript.fingerprint;
  /** 没有算出来时再算一次。 */
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<RescriptPreview | null>(null);
  const [problem, setProblem] = useState('');
  // 没收到回答时编号不变，再点一次不会改两遍。
  const [requestId] = useState(() => crypto.randomUUID());
  const latest = useRef({ onChanged, onStale });
  latest.current = { onChanged, onStale };
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 变了就再算一次
  useEffect(() => {
    setPreview(null);
    setProblem('');
    const controller = new AbortController();
    api<RescriptPreview>('POST', `${url}/preview`, {
      body: { scriptEpisodeId, decisions, seen },
      signal: controller.signal,
    }).then(setPreview, async (error) => {
      if (controller.signal.aborted) return;
      if (!(error instanceof ApiFailure)) throw error;
      if (error.code === 'version_conflict') {
        const isRead = await latest.current.onStale();
        // 读到了新的，seen 就变了，会接着算；有要重新决定的，这个窗口会关上。
        if (!controller.signal.aborted && !isRead) setProblem('没有算出来：没有读到最新的内容');
      } else if (error.uncertain) setProblem(`没有算出来：${error.message}`);
      else latest.current.onChanged(`还不能确认：${error.message}`, error.place ?? null);
    });
    return () => controller.abort();
  }, [url, scriptEpisodeId, seen, decisions, attempt]);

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
        onUncertain();
        setProblem(`不确定有没有改好，请再点一次“全部改好”，不会改两遍：${error.message}`);
      } else onChanged(error.message, error.place ?? null);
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
          <Summary summary={preview.summary}>
            <Kept rescript={rescript} decisions={decisions} onShow={onShow} />
          </Summary>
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
      <footer className="rescript-foot">
        <Problem text={problem} />
        <div className="dialog-actions">
          <Button disabled={busy} onClick={onClose}>
            回去再看看
          </Button>
          {!preview && problem ? (
            <Button variant="primary" onClick={() => setAttempt((now) => now + 1)}>
              再算一次
            </Button>
          ) : (
            <Button variant="primary" disabled={!preview || busy} onClick={() => void confirm()}>
              全部改好
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}

/** 保持原样的有哪几处。删掉的段落默认就是保持原样，不列出来容易漏。 */
function Kept({
  rescript,
  decisions,
  onShow,
}: Pick<PreviewProps, 'rescript' | 'decisions' | 'onShow'>) {
  const keys = new Set(decisions.flatMap(({ key, choice }) => (choice === 'keep' ? key : [])));
  const kept = rescript.plan.changes.filter(({ key }) => keys.has(key));
  if (kept.length === 0) return null;
  return (
    <section className="rescript-kept" aria-label="保持原样的">
      <h3>这 {kept.length} 处不照新剧本改</h3>
      <ul>
        {kept.map((change) => (
          <li key={change.key}>
            <span>
              {titleOf(change, rescript)}，{choiceLabel(change, 'keep')}
              {excerptOf(change, rescript) && (
                <span className="muted">：{excerptOf(change, rescript)}</span>
              )}
            </span>
            <Button
              size="small"
              variant="quiet"
              aria-label={`去看：${titleOf(change, rescript)}`}
              onClick={() => onShow(change.key)}
            >
              去看
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
