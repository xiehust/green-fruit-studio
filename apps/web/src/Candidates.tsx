import type { Candidate, Selection } from '@green-fruit/shared';
import { FreshnessNotice } from './FreshnessNotice.tsx';
import { JumpButton } from './JumpButton.tsx';
import { MediaPlayer } from './MediaPlayer.tsx';
import { formatPrice } from './money.ts';
import { candidateName } from './NextSteps.tsx';
import { describeSelection, SelectButton } from './SelectButton.tsx';

/** 一个镜头的全部视频候选，并排比较，选用其中一个。 */
export function Candidates({
  candidates,
  selection,
  segmentId,
  expired,
  onChanged,
}: {
  candidates: Candidate[];
  selection: Selection | null;
  /** 需要处理的过期候选，“下一步”里说明怎么做。 */
  expired: Candidate | undefined;
  segmentId: string;
  onChanged: () => Promise<void>;
}) {
  return (
    <section id="candidates" tabIndex={-1} className="card wide block" aria-label="候选">
      <h2>候选（{candidates.length}）</h2>
      {candidates.length === 0 ? (
        <p className="muted">还没有候选。每次成功生成的视频都是一个候选。</p>
      ) : (
        <>
          <p className="muted">
            {selection
              ? '可以随时换。换掉或取消都不会删除候选；新的候选生成后，也不会自动替换选用的。'
              : '比较之后选用一个。没有选用的也会一直保留。'}
          </p>
          <div className={`candidates ${candidates[0]?.aspectRatio === '16:9' ? 'landscape' : ''}`}>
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
        </>
      )}
    </section>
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
  const selected = selection?.jobId === jobId;
  return (
    <article
      id={`candidate-${jobId}`}
      tabIndex={-1}
      className={`candidate ${selected ? 'selected' : ''}`}
      aria-label={name}
    >
      <header className="actions">
        <strong>{name}</strong>
        {selected && <span className="badge approved">已选用</span>}
        {candidate.expired && <span className="badge changed">可能过期</span>}
      </header>
      <MediaPlayer result={result} label={`${name}的视频`} />
      <p className="muted">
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
      <FreshnessNotice jobId={jobId} freshness={candidate} onChanged={onChanged}>
        {isCurrent ? (
          <JumpButton to="next">有影响，重做</JumpButton>
        ) : (
          <span className="muted">有影响的话不用管它，用没过期的候选</span>
        )}
      </FreshnessNotice>
      <div className="actions small">
        <SelectButton
          url={`/api/segments/${segmentId}/selection`}
          jobId={jobId}
          selection={selection}
          name={name}
          onChanged={onChanged}
        />
      </div>
      <details>
        <summary>生成时的镜头内容和提示词</summary>
        <dl>
          {content.map(({ label, value }) => (
            <div key={label} className="pair">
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
