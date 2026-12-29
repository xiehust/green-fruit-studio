import {
  type Candidate,
  type Job,
  type Selection,
  seconds,
  VIDEO_MODE_LABELS,
} from '@green-fruit/shared';
import { Check, Clapperboard, History } from 'lucide-react';
import { FreshnessNotice } from './FreshnessNotice.tsx';
import { formatDeadline } from './generate/ModeCards.tsx';
import { JumpButton } from './JumpButton.tsx';
import { MediaPlayer } from './MediaPlayer.tsx';
import { formatPrice } from './money.ts';
import { candidateName } from './NextSteps.tsx';
import { PausedJobs } from './PausedJobs.tsx';
import { describeSelection, SelectButton } from './SelectButton.tsx';
import { Badge } from './ui/Badge.tsx';
import { classes } from './ui/classes.ts';
import { EmptyState } from './ui/EmptyState.tsx';
import { Notice } from './ui/Notice.tsx';
import { Panel } from './ui/Panel.tsx';
import { ProgressBar } from './ui/Progress.tsx';

/** 一个镜头的全部视频候选，并排比较，选用其中一个。 */
export function Candidates({
  candidates,
  selection,
  segmentId,
  expired,
  running,
  paused,
  onChanged,
}: {
  candidates: Candidate[];
  selection: Selection | null;
  /** 需要处理的过期候选，“下一步”里说明怎么做。 */
  expired: Candidate | undefined;
  /** 正在进行的视频任务，好了会多一个候选。 */
  running: readonly Job[];
  /** 停着的视频任务。 */
  paused: readonly Job[];
  segmentId: string;
  onChanged: () => Promise<void>;
}) {
  return (
    <Panel
      id="candidates"
      tabIndex={-1}
      aria-label="候选"
      title={`候选（${candidates.length}）`}
      note={candidates.length > 0 && !selection && '比较之后选用一个。没有选用的也会一直保留。'}
    >
      {candidates.length > 0 && selection && (
        <p className="muted">
          可以随时换。换掉或取消都不会删除候选；新的候选生成后，也不会自动替换选用的。
        </p>
      )}
      {running.length > 0 && <Running jobs={running} />}
      {paused.length > 0 && (
        <Notice tone="warning">
          <PausedJobs jobs={paused} />
        </Notice>
      )}
      {candidates.length === 0 ? (
        running.length + paused.length === 0 && (
          <EmptyState icon={Clapperboard}>还没有候选。每次成功生成的视频都是一个候选。</EmptyState>
        )
      ) : (
        <div
          className={classes('candidates', candidates[0]?.aspectRatio === '16:9' && 'landscape')}
        >
          {candidates.map((candidate) => (
            <CandidateCard
              key={candidate.jobId}
              candidate={candidate}
              name={candidateName(candidates, candidate)}
              isCurrent={candidate === expired}
              selection={selection}
              segmentId={segmentId}
              onChanged={onChanged}
            />
          ))}
        </div>
      )}
    </Panel>
  );
}

/** 批量要等很久，所以写明最晚到什么时候，不显示一直在动的进度条。 */
function Running({ jobs }: { jobs: readonly Job[] }) {
  const isWaiting = jobs.every((job) => job.mode === 'batch');
  const deadline = jobs.flatMap((job) => job.expiresAt ?? []).sort()[0];
  const text = isWaiting
    ? `有 ${jobs.length} 个批量任务在等，闲时生成${deadline ? `，最晚到 ${formatDeadline(deadline)}` : ''}`
    : '正在生成下一个候选';
  return (
    <div className="generating">
      <span>{text}</span>
      {!isWaiting && <ProgressBar label={text} value={null} />}
    </div>
  );
}

function CandidateCard({
  candidate,
  name,
  isCurrent,
  selection,
  segmentId,
  onChanged,
}: {
  candidate: Candidate;
  name: string;
  /** 就是“下一步”里说的那个。 */
  isCurrent: boolean;
  selection: Selection | null;
  segmentId: string;
  onChanged: () => Promise<void>;
}) {
  const { jobId, result, createdAt, costCents, simulated, approvals, content, prompt } = candidate;
  const { modelLabel, mode } = candidate;
  const selected = selection?.jobId === jobId;
  return (
    <article
      id={`candidate-${jobId}`}
      tabIndex={-1}
      className={classes('candidate', selected && 'selected')}
      aria-label={name}
    >
      <MediaPlayer result={result} label={`${name}的视频`} showDuration={false} />
      <header className="candidate-header">
        <strong>{name}</strong>
        {selected && (
          <Badge tone="ok" icon={Check}>
            已选用
          </Badge>
        )}
        {candidate.expired && (
          <Badge tone="warn" icon={History}>
            可能过期
          </Badge>
        )}
        <SelectButton
          url={`/api/segments/${segmentId}/selection`}
          jobId={jobId}
          selection={selection}
          name={name}
          onChanged={onChanged}
        />
      </header>
      <FreshnessNotice jobId={jobId} freshness={candidate} onChanged={onChanged}>
        {isCurrent ? (
          <JumpButton to="next">有影响，重做</JumpButton>
        ) : (
          <span className="muted">有影响的话，不选用它就行</span>
        )}
      </FreshnessNotice>
      <p className="muted">
        {modelLabel}（{VIDEO_MODE_LABELS[mode]}），{seconds(result.durationMs)} 秒，
        {new Date(createdAt).toLocaleString('zh-CN')} 生成，花费 {formatPrice(costCents, simulated)}
        <br />
        定稿：{approvals.join('；')}
        {selected && (
          <>
            <br />
            {describeSelection(selection)}
          </>
        )}
      </p>
      <details>
        <summary>生成时的镜头内容和提示词</summary>
        <dl className="pairs">
          {content.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <pre className="prompt">{prompt}</pre>
      </details>
    </article>
  );
}
