import type { SelectOnly } from '@green-fruit/shared';
import { Check, Link2, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { shotsLabel } from '../batch/words.ts';
import { VideoThumb } from '../MediaPlayer.tsx';
import { Problem } from '../Problems.tsx';
import { ACTIVITY_LABELS } from '../stages.ts';
import { Button } from '../ui/Button.tsx';
import { Modal } from '../ui/Modal.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { type ListedShot, onlyCandidates, useEpisodeShots } from './EpisodeShots.tsx';

/**
 * 镜头列表上面的一行：有几个镜头只有一个候选，可以一起选用。先列出是哪几个，确认一次；有一段和列出来的
 * 不一样，就一个都不选用。
 */
export function OnlyCandidates() {
  const { episodeId, shots } = useEpisodeShots();
  const ready = onlyCandidates(shots);
  /** 对话框里列出来的。打开之后不跟着变，确认的就是看到的。 */
  const [listed, setListed] = useState<ListedShot[][] | null>(null);
  /** 这一次没有做成：有的和列出来的不一样，要重新列；或者没收到回答，可以原样再试。 */
  const [failed, setFailed] = useState<'changed' | 'unsure' | null>(null);
  const { run, busy, problem } = useAction();
  const count = ready.flat().length;
  const total = listed?.flat().length ?? 0;
  const joined = listed?.filter((own) => own.length > 1).length ?? 0;

  async function choose() {
    if (!listed) return;
    const choices = listed.flatMap(([first]) =>
      first?.progress?.onlyCandidate
        ? [{ segmentId: first.segmentId, jobId: first.progress.onlyCandidate }]
        : [],
    );
    await run('选用', async () => {
      try {
        const body: SelectOnly = { choices };
        await api('POST', `/api/episodes/${episodeId}/selections`, { body });
      } catch (error) {
        setFailed(error instanceof ApiFailure && error.uncertain ? 'unsure' : 'changed');
        throw error;
      }
      setListed(null);
      notify(`选用了 ${total} 个镜头的候选`);
    });
  }
  const list = () => {
    setFailed(null);
    setListed(ready.length > 0 ? ready : null);
  };
  return (
    <>
      {count > 0 && (
        <div className="only-candidates">
          <p>{count} 个镜头只有一个候选</p>
          <Button size="small" icon={Check} onClick={list}>
            都选用
          </Button>
        </div>
      )}
      <Modal
        open={listed !== null}
        onClose={() => setListed(null)}
        title={`选用这 ${total} 个镜头的候选？`}
      >
        <p>
          它们都只有一个候选。不花钱，选用之后随时可以换。
          {joined > 0 && `有 ${joined} 段是几个镜头合成的，选用之后，段里的镜头都用它。`}
        </p>
        <ul className="plain-list only-list">
          {listed?.map((own) => (
            <li key={own[0]?.segmentId}>
              <VideoThumb videoId={own[0]?.progress?.videoId} atMs={own[0]?.progress?.videoAtMs} />
              <div>
                <p>
                  <strong>{shotsLabel(own)}</strong>
                  {own.length > 1 && (
                    <span className="only-joined">
                      <Link2 size={12} aria-hidden />
                      合成一段，一起选用
                    </span>
                  )}
                </p>
                <p className="muted cut">
                  {own.map(({ action }) => action || '没有动作').join('；')}
                </p>
                <OtherJob shot={own[0]} />
              </div>
            </li>
          ))}
        </ul>
        <div className="only-bottom">
          {failed && <Problem text={problem} />}
          <div className="dialog-actions">
            <Button data-first-focus onClick={() => setListed(null)}>
              取消
            </Button>
            {failed === 'changed' ? (
              <Button variant="primary" icon={RotateCw} onClick={list}>
                按最新的重新列出
              </Button>
            ) : (
              <Button variant="primary" disabled={busy} onClick={() => void choose()}>
                都选用
              </Button>
            )}
          </div>
        </div>
      </Modal>
    </>
  );
}

/** 还在再出一个，或者有任务停着的，也可以先选用，但要让人知道。 */
function OtherJob({ shot }: { shot: ListedShot | undefined }) {
  const { active, attentionJobId } = shot?.progress ?? {};
  const text = attentionJobId
    ? '还有任务等你处理'
    : active && `另有任务：${ACTIVITY_LABELS[active]}`;
  return text && <p className="warning-text">{text}</p>;
}
