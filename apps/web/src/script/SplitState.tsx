import { ACTIVE_STATUSES, type ScriptEpisode } from '@green-fruit/shared';
import { Check, RotateCw, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { PriceHold, type PriceMemory, PriceMemoryContext, seenBefore } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Notice } from '../ui/Notice.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { useAction } from '../useAction.ts';
import { useSubmission } from '../useSubmission.ts';
import { ModelNotice, SplitCost } from './ModelNotice.tsx';
import {
  describeEstimate,
  describeProgress,
  describeSplitCost,
  describeTokens,
  SPLIT_STEPS,
  seenEpisode,
  splitOffer,
  splitStep,
} from './split-job.ts';

export const isSplitting = ({ job }: Pick<ScriptEpisode, 'job'>) =>
  job !== null && ACTIVE_STATUSES.includes(job.status);

/** 重新读取这一集，用来决定能不能再拆一次。 */
export interface EpisodeReader {
  /** 返回有没有真的读到。 */
  read: () => Promise<boolean>;
  /** 最近一次没有读到。可能已经在拆了，所以不能再提交。 */
  stale: boolean;
}

/** 提交一次拆分。重试和重新拆也用它，都是新的一次请求。 */
export function useSplit(episode: ScriptEpisode, { read, stale }: EpisodeReader) {
  const { submit, busy, problem, unconfirmed, blocked } = useSubmission(
    `/api/works/${episode.work.id}/breakdowns`,
    episode.jobs,
    read,
  );
  const split = () =>
    submit(
      { fingerprint: episode.model.fingerprint, scriptEpisodes: [seenEpisode(episode)] },
      {
        what: `拆第 ${episode.order} 集，${describeEstimate(episode.model, [episode])}`,
        isReal: !episode.model.simulated,
      },
    );
  return { split, busy, blocked: busy || blocked || stale, problem, unconfirmed };
}

/** 还没有拆分稿时，中间显示的内容：开始拆、正在拆，或者没有拆成。 */
export function SplitState({ episode, reader }: { episode: ScriptEpisode; reader: EpisodeReader }) {
  const { split, busy, blocked, problem, unconfirmed } = useSplit(episode, reader);
  const { job, model } = episode;
  const offer = splitOffer(model, [episode]);
  // 正在拆的时候付费按钮不在页面里。价格记在这里，途中别处改了单价，没有拆成时“再试一次”才会停住。
  const seen: PriceMemory = useRef(null);
  useEffect(() => {
    seen.current ??= seenBefore(offer);
  });
  if (isSplitting(episode)) return <Splitting episode={episode} onChanged={reader.read} />;
  const failed = job?.status === 'failed' ? job : null;
  return (
    <div className="script-start">
      <h1>{failed ? '这一集没有拆成' : '还没有拆成镜头'}</h1>
      {failed ? (
        <Notice tone="error" label="没有拆成的原因">
          <p>
            <strong>{failed.problem}</strong>
          </p>
          <p>
            {describeSplitCost(failed)}
            {failed.usage && `。${describeTokens(failed)}`}。用的是 {failed.modelLabel}。
          </p>
          <p>不会自动重试。可以再试一次，或者先改一改剧本再导入。</p>
        </Notice>
      ) : (
        <p>模型会把这一集拆成场和镜头，写好景别、运镜和动作。台词原样保留，一个字都不改。</p>
      )}
      <ModelNotice model={model} workId={episode.work.id} scriptEpisodeId={episode.id} />
      <Problem text={problem} />
      <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
      <PriceMemoryContext value={seen}>
        <PriceHold offer={offer}>
          <div className="actions">
            <Button
              variant={model.simulated ? 'primary' : 'paid'}
              size="large"
              icon={failed ? RotateCw : Sparkles}
              disabled={blocked || model.problem !== null}
              onClick={() => void split()}
            >
              {failed ? '再试一次' : '开始拆'}
            </Button>
            <SplitCost
              model={model}
              workId={episode.work.id}
              scriptEpisodeId={episode.id}
              episodes={[episode]}
            />
          </div>
        </PriceHold>
      </PriceMemoryContext>
    </div>
  );
}

function Splitting({
  episode,
  onChanged,
}: {
  episode: ScriptEpisode;
  onChanged: () => Promise<unknown>;
}) {
  const { run, busy, problem } = useAction();
  const { job, workerRunning } = episode;
  if (!job) return null;
  const now = splitStep(job);
  return (
    <div className="script-start" aria-busy="true">
      <h1>正在拆这一集</h1>
      <ProgressBar label="正在拆这一集" value={null} />
      <ol className="script-steps">
        {SPLIT_STEPS.map((step, index) => (
          <li
            key={step}
            className={classes(index < now && 'done', index === now && 'now')}
            aria-current={index === now ? 'step' : undefined}
          >
            <span aria-hidden="true">{index < now ? <Check size={13} /> : index + 1}</span>
            {step}
          </li>
        ))}
      </ol>
      <p role="status">{describeProgress(job, workerRunning)}</p>
      <p className="muted">用 {job.modelLabel}。可以离开这一页，回来接着看。</p>
      <Problem text={problem} />
      {job.status === 'queued' && (
        <div className="actions">
          <Button
            unlocked
            icon={X}
            disabled={busy}
            onClick={() =>
              void run('取消', async () => {
                try {
                  await api('POST', `/api/jobs/${job.id}/cancel`);
                } finally {
                  await onChanged();
                }
              })
            }
          >
            先不拆了
          </Button>
        </div>
      )}
    </div>
  );
}

/** 已经有拆分稿时，又拆了一次的进展，写在上面，不挡住现在这份。 */
export function ResplitNotice({
  episode,
  currentId,
  onShow,
}: {
  episode: ScriptEpisode;
  currentId: string;
  onShow: (breakdownId: string) => void;
}) {
  const { job, breakdowns } = episode;
  const [newest] = breakdowns;
  /** 看过、不用再提醒的那一次。 */
  const [seen, setSeen] = useState<string | null>(null);
  if (job && isSplitting(episode)) {
    return (
      <Notice tone="info" role="status">
        <p>正在重新拆。{describeProgress(job, episode.workerRunning)}现在这份还能接着改。</p>
        <ProgressBar label="正在重新拆" value={null} />
      </Notice>
    );
  }
  if (job?.status === 'failed' && job.id !== seen) {
    return (
      <Notice tone="warning">
        <p>
          重新拆没有成功：{job.problem}。{describeSplitCost(job)}。现在这份没有变。
        </p>
        <div className="actions">
          <Button unlocked size="small" onClick={() => setSeen(job.id)}>
            知道了
          </Button>
        </div>
      </Notice>
    );
  }
  if (newest && newest.id !== currentId) {
    return (
      <Notice tone="info">
        <p>
          有更新的一份拆分稿：{newest.scenes} 场、{newest.shots} 个镜头。现在看的是原来的一份。
        </p>
        <div className="actions">
          <Button unlocked size="small" onClick={() => onShow(newest.id)}>
            看新的一份
          </Button>
        </div>
      </Notice>
    );
  }
  return null;
}
