import {
  ACTIVE_STATUSES,
  ATTENTION_STATUSES,
  type Character,
  type Job,
  type LineSpeech,
  SCENARIOS,
  type Scenario,
  type SegmentPreview,
  type Shot,
  type ShotJobs,
  SPEECH_SCENARIOS,
  type Take,
} from '@green-fruit/shared';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { BudgetMissing, BudgetSummary } from './BudgetSummary.tsx';
import { Candidates } from './Candidates.tsx';
import { FreshnessNotice } from './FreshnessNotice.tsx';
import { JobCard } from './JobCard.tsx';
import { JumpButton } from './JumpButton.tsx';
import { LoadedView } from './LoadedView.tsx';
import { MediaPlayer } from './MediaPlayer.tsx';
import { describeSpending, formatPrice, formatYuan } from './money.ts';
import { expiredCandidate, NextSteps } from './NextSteps.tsx';
import { PreviewDetails } from './PreviewDetails.tsx';
import { RefreshProblem } from './RefreshProblem.tsx';
import { ScenarioSelect } from './ScenarioSelect.tsx';
import { describeSelection, SelectButton } from './SelectButton.tsx';
import { useLatest } from './useLatest.ts';
import { useLoad } from './useLoad.ts';
import { usePolling } from './usePolling.ts';
import { useSubmission } from './useSubmission.ts';

interface Props {
  /** 已保存的内容。 */
  shot: Shot;
  characters: Character[];
  /** 上面的表单里有没有还没保存的改动。 */
  unsaved: boolean;
  /** 每次保存后变化，要重新读取。 */
  revision: number;
  /** 要在页面开头提醒的事有变化。 */
  onReminders: (reminders: Reminder[]) => void;
}

/** 要人处理、但在页面下方的事，放到页面开头提醒。 */
export interface Reminder {
  text: string;
  action: string;
  to: string;
}

function remindersOf(jobs: ShotJobs): Reminder[] {
  const waiting = jobs.jobs.find(({ status }) => ATTENTION_STATUSES.includes(status));
  return [
    ...(expiredCandidate(jobs)
      ? [{ text: '内容改过，视频可能过期了。', action: '去看怎么处理', to: 'next' }]
      : []),
    ...(waiting
      ? [{ text: '有生成任务等你处理。', action: '去处理', to: `job-${waiting.id}` }]
      : []),
  ];
}

/** 镜头的制作：配音、生成视频、任务进展。和上面的表单各自独立，刷新时不影响正在填写的内容。 */
export function ShotProduction(props: Props) {
  const jobsUrl = `/api/shots/${props.shot.id}/jobs`;
  const previewUrl = `/api/segments/${props.shot.segment.id}/preview`;
  const jobs = useLoad<ShotJobs>(jobsUrl);
  const preview = useLoad<SegmentPreview>(previewUrl);
  return (
    <LoadedView state={jobs.state} reload={jobs.reload}>
      {(loadedJobs) => (
        <LoadedView state={preview.state} reload={preview.reload}>
          {(loadedPreview) => (
            <Production
              {...props}
              jobs={{ loaded: loadedJobs, url: jobsUrl }}
              preview={{ loaded: loadedPreview, url: previewUrl }}
            />
          )}
        </LoadedView>
      )}
    </LoadedView>
  );
}

function Production({
  shot,
  characters,
  unsaved,
  revision,
  onReminders,
  ...initial
}: Props & {
  jobs: { loaded: ShotJobs; url: string };
  preview: { loaded: SegmentPreview; url: string };
}) {
  const jobs = useLatest(initial.jobs.loaded, initial.jobs.url);
  const preview = useLatest(initial.preview.loaded, initial.preview.url);
  const { refresh: refreshJobs } = jobs;
  const { refresh: refreshPreview } = preview;
  // 保存后，或者有了新的配音，报价和检查都会变。
  const takes = jobs.latest.lines
    .map((line) => [line.take?.mediaId, line.takes[0]?.jobId].join())
    .join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 和 takes 变化表示要重新读取
  useEffect(() => {
    void refreshPreview();
  }, [refreshPreview, revision, takes]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 变化表示要重新读取
  useEffect(() => {
    void refreshJobs();
  }, [refreshJobs, revision]);
  usePolling(
    jobs.latest.jobs.some((job) => ACTIVE_STATUSES.includes(job.status)),
    refreshJobs,
  );

  useEffect(() => onReminders(remindersOf(jobs.latest)), [onReminders, jobs.latest]);
  const generating = jobs.latest.jobs.some(
    (job) => job.kind === 'video' && ACTIVE_STATUSES.includes(job.status),
  );
  const unsettled = jobs.latest.jobs.find(
    (job) => job.kind === 'video' && ATTENTION_STATUSES.includes(job.status),
  );
  const refresh = async () => {
    await Promise.all([refreshJobs(), refreshPreview()]);
  };
  return (
    <>
      <RefreshProblem problem={jobs.problem || preview.problem} refresh={refresh} />
      {unsaved && (
        <p className="notice warning">
          上面有没保存的改动。下面检查和生成的都是上次保存的内容，请先保存。
        </p>
      )}
      <NextSteps
        jobs={jobs.latest}
        generating={generating}
        unsettled={unsettled}
        workId={shot.work.id}
      />
      {shot.lines.length > 0 && (
        <SpeechCard
          shot={shot}
          characters={characters}
          jobs={jobs.latest}
          unsaved={unsaved}
          onSubmitted={refresh}
        />
      )}
      <VideoCard
        segmentId={shot.segment.id}
        workId={shot.work.id}
        preview={preview.latest}
        jobs={jobs.latest}
        generating={generating}
        unsettled={unsettled}
        unsaved={unsaved}
        onSubmitted={refresh}
      />
      <Candidates
        candidates={jobs.latest.candidates}
        selection={jobs.latest.selection}
        segmentId={shot.segment.id}
        expired={expiredCandidate(jobs.latest)}
        onChanged={refresh}
      />
      <section className="card wide block" aria-label="这个镜头的生成记录">
        <h2>生成记录</h2>
        <p className="muted">
          这个镜头一共花费 {describeSpending(jobs.latest.spending.simulated, true)}
        </p>
        {jobs.latest.jobs.length === 0 ? (
          <p className="muted">还没有生成过。</p>
        ) : (
          jobs.latest.jobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              workerRunning={jobs.latest.workerRunning}
              showResult={false}
              onChanged={refresh}
            />
          ))
        )}
      </section>
    </>
  );
}

function SpeechCard({
  shot,
  characters,
  jobs,
  unsaved,
  onSubmitted,
}: {
  shot: Shot;
  characters: Character[];
  jobs: ShotJobs;
  unsaved: boolean;
  onSubmitted: () => Promise<void>;
}) {
  const [scenario, setScenario] = useState<Scenario>('success');
  const { submit, busy, problem } = useSubmission(`/api/shots/${shot.id}/speech`, onSubmitted);
  const noBudget = jobs.budget.limitCents === null;
  const blocked = busy || unsaved || noBudget;
  const rows = shot.lines.flatMap((line) => {
    const speech = jobs.lines.find((one) => one.lineId === line.id);
    const name = characters.find((one) => one.id === line.characterId)?.name ?? '';
    return speech ? [{ line, speech, name }] : [];
  });
  const ready = rows.filter(({ speech }) => !speech.pending && !speech.problem);
  const missing = ready.filter(({ speech }) => speech.takes.length === 0);
  // 过期的在各自的提示里重做。有好几句时，才多给一个一起重做的。
  const outdated = ready
    .filter(({ speech }) => !speech.take && !remade(speech))
    .filter(({ speech }) => speech.takes.length > 0);
  const priceOf = (chosen: typeof rows) =>
    formatPrice(
      chosen.reduce((sum, { speech }) => sum + speech.cents, 0),
      true,
    );
  // 视频没有过期时，过期的配音可以先放着。
  const settled = jobs.candidates.length > 0 && !expiredCandidate(jobs);
  const speak = (chosen: typeof rows) =>
    submit({
      scenario,
      lines: chosen.map(({ speech: { lineId, fingerprint } }) => ({ lineId, fingerprint })),
    });

  return (
    <section id="speech" tabIndex={-1} className="card wide block" aria-label="配音">
      <h2>配音</h2>
      <p className="muted">
        现在是模拟配音：时长按字数算，声音是起伏的单音，不是说话。语气只写进视频提示词，不影响配音。
      </p>
      {noBudget && <BudgetMissing workId={shot.work.id} />}
      {settled && rows.some(({ speech }) => speech.takes.length > 0 && !speech.take) && (
        <p>现在的视频不受影响。要重新生成视频时，才需要处理下面过期的配音。</p>
      )}
      <ul className="plain">
        {rows.map((row) => {
          const { line, speech, name } = row;
          return (
            <li key={line.id} className="take" aria-label={`配音：${line.text}`}>
              <span>
                {name}：{line.text}
              </span>
              {speech.problem && (
                <span className="warning-text">
                  {speech.problem}{' '}
                  <Link to={`/characters/${line.characterId}`}>去{name}的角色页</Link>
                </span>
              )}
              {speech.pending && speech.takes.every((take) => !take.expired) && (
                <span className="muted">正在生成，或等你处理，见下面的记录</span>
              )}
              <Takes
                speech={speech}
                text={line.text}
                onChanged={onSubmitted}
                redo={(label) =>
                  !speech.pending &&
                  !speech.problem && (
                    <button type="button" disabled={blocked} onClick={() => void speak([row])}>
                      {label}（{formatYuan(speech.cents)}）
                    </button>
                  )
                }
              />
            </li>
          );
        })}
      </ul>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        {missing.length > 0 && (
          <button
            type="button"
            className="primary"
            disabled={blocked}
            onClick={() => void speak(missing)}
          >
            生成 {missing.length} 句配音，预计 {priceOf(missing)}
          </button>
        )}
        {outdated.length > 1 && (
          <button type="button" disabled={blocked} onClick={() => void speak(outdated)}>
            都有影响，{outdated.length} 句一起重做，预计 {priceOf(outdated)}
          </button>
        )}
        <ScenarioSelect options={SPEECH_SCENARIOS} value={scenario} onChange={setScenario} />
      </div>
    </section>
  );
}

/** 选用的过期了，但已经有没过期的：再重做没有用，要换上它。 */
const remade = ({ takes, take }: LineSpeech) =>
  take ? undefined : takes.find((one) => !one.expired);

/** 一句台词的配音候选：先显示现在用的，其余收起来，可以选回更早的。 */
function Takes({
  speech,
  text,
  onChanged,
  redo,
}: {
  speech: LineSpeech;
  text: string;
  onChanged: () => Promise<void>;
  /** 重做的按钮。现在不能重做时没有。 */
  redo: (label: string) => ReactNode;
}) {
  const { takes, selection, currentId, lineId } = speech;
  const nameOf = (take: Take) => `配音候选 ${takes.length - takes.indexOf(take)}`;
  const current = takes.find((take) => take.jobId === currentId);
  if (!current) return <span className="muted">还没有配音</span>;
  const fresh = remade(speech);
  const others = takes.filter((take) => take !== current && take !== fresh);
  /** 觉得有影响时怎么办。 */
  const affected = (take: Take) => {
    if (take !== current) return <span className="muted">有影响的话，不选用它就行</span>;
    if (fresh) return <span className="muted">有影响的话，选用上面新的配音</span>;
    if (speech.pending) return <span className="muted">正在重做，或等你处理，见下面的记录</span>;
    return (
      redo('有影响，重做') || <span className="muted">有影响的话，先解决上面的问题再重做</span>
    );
  };
  const show = (take: Take) => (
    <article key={take.jobId} className="stack" aria-label={`${nameOf(take)}：${text}`}>
      <div className="take">
        <span className="muted">{nameOf(take)}</span>
        {take === current && selection && <span className="badge approved">已选用</span>}
        {take === current && !selection && !take.expired && (
          <span className="badge approved">自动用最新的</span>
        )}
        {take.expired && <span className="badge changed">可能过期</span>}
        <MediaPlayer result={take.result} label={`${nameOf(take)}：${text}`} />
        <span className="muted">
          {take.voice}，{new Date(take.createdAt).toLocaleString('zh-CN')}，
          {formatPrice(take.costCents, take.simulated)}
          {take === current && selection && `，${describeSelection(selection)}`}
        </span>
        {(takes.length > 1 || selection) && (
          <SelectButton
            url={`/api/lines/${lineId}/selection`}
            jobId={take.jobId}
            selection={selection}
            name={nameOf(take)}
            onChanged={onChanged}
          />
        )}
      </div>
      <FreshnessNotice jobId={take.jobId} freshness={take} onChanged={onChanged}>
        {affected(take)}
      </FreshnessNotice>
    </article>
  );
  return (
    <div className="stack full">
      {fresh && (
        <div className="notice success">
          <p>
            <strong>已经有新的配音，请选用它。</strong>选用过的不会自动换掉。
          </p>
          {show(fresh)}
        </div>
      )}
      {show(current)}
      {!current.expired && <div>{redo('重做')}</div>}
      {others.length > 0 && (
        <details>
          <summary>其他 {others.length} 个配音候选</summary>
          <div className="stack below">{others.map(show)}</div>
        </details>
      )}
    </div>
  );
}

function VideoCard({
  segmentId,
  workId,
  preview,
  jobs,
  generating,
  unsettled,
  unsaved,
  onSubmitted,
}: {
  segmentId: string;
  workId: string;
  preview: SegmentPreview;
  jobs: ShotJobs;
  generating: boolean;
  unsettled: Job | undefined;
  unsaved: boolean;
  onSubmitted: () => Promise<void>;
}) {
  const [scenario, setScenario] = useState<Scenario>('success');
  const { submit, busy, problem } = useSubmission(`/api/segments/${segmentId}/videos`, onSubmitted);
  const { quote } = preview;
  return (
    <section id="generate" tabIndex={-1} className="card wide block" aria-label="生成视频">
      <h2>生成视频</h2>
      <PreviewDetails preview={preview} />
      <BudgetSummary budget={jobs.budget} workId={workId} />
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      {unsettled && (
        <p className="notice warning">
          {unsettled.status === 'unknown'
            ? '上一次生成有没有成功还不知道，供应商可能已经收了钱。请先处理它；现在再生成一个，可能会付两次钱。'
            : '上一次的视频已经生成，也花了钱，只是还没有保存好。请先处理它，不用再花一次钱。'}{' '}
          <JumpButton to={`job-${unsettled.id}`}>去处理上一次生成</JumpButton>
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          // 上一次还没有结果时，再生成一个不是该先做的事。
          className={unsettled || generating ? '' : 'primary'}
          disabled={busy || unsaved || !quote || jobs.budget.limitCents === null}
          onClick={() => void submit({ scenario, fingerprint: quote?.fingerprint })}
        >
          {quote ? `生成视频，预计 ${formatPrice(quote.cents, quote.simulated)}` : '生成视频'}
        </button>
        <ScenarioSelect options={SCENARIOS} value={scenario} onChange={setScenario} />
      </div>
      {generating && (
        <p role="status">正在生成，好了会出现在下面的“候选”里。再点会另外生成一个，费用另算。</p>
      )}
      <p className="muted">可以多次生成，每次成功都多一个候选，费用分别计算。</p>
    </section>
  );
}
