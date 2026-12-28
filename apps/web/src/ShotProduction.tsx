import {
  ACTIVE_STATUSES,
  type Character,
  SCENARIOS,
  type Scenario,
  type SegmentPreview,
  type Shot,
  type ShotJobs,
  SPEECH_SCENARIOS,
} from '@green-fruit/shared';
import { useEffect, useState } from 'react';
import { BudgetSummary } from './BudgetSummary.tsx';
import { JobCard } from './JobCard.tsx';
import { LoadedView } from './LoadedView.tsx';
import { MediaPlayer } from './MediaPlayer.tsx';
import { describeSpending, formatPrice, formatYuan } from './money.ts';
import { PreviewDetails } from './PreviewDetails.tsx';
import { RefreshProblem } from './RefreshProblem.tsx';
import { ScenarioSelect } from './ScenarioSelect.tsx';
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
  const takes = jobs.latest.lines.map((line) => line.take?.mediaId).join();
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
        unsaved={unsaved}
        onSubmitted={refresh}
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
  const rows = shot.lines.flatMap((line) => {
    const speech = jobs.lines.find((one) => one.lineId === line.id);
    const name = characters.find((one) => one.id === line.characterId)?.name ?? '';
    return speech ? [{ line, speech, name }] : [];
  });
  const missing = rows.filter(({ speech }) => !speech.take && !speech.pending && !speech.problem);
  const total = missing.reduce((sum, { speech }) => sum + speech.cents, 0);
  const speak = (chosen: typeof rows) =>
    submit({
      scenario,
      lines: chosen.map(({ speech: { lineId, fingerprint } }) => ({ lineId, fingerprint })),
    });

  return (
    <section className="card wide block" aria-label="配音">
      <h2>配音</h2>
      <p className="muted">
        现在是模拟配音：时长按字数算，声音是起伏的单音，不是说话。语气只写进视频提示词，不影响配音。
      </p>
      <ul className="plain">
        {rows.map((row) => {
          const { line, speech, name } = row;
          return (
            <li key={line.id} className="take" aria-label={`配音：${line.text}`}>
              <span>
                {name}：{line.text}
              </span>
              {speech.take ? (
                <MediaPlayer result={speech.take} label={`${name}：${line.text}`} />
              ) : (
                <span className="muted">还没有配音</span>
              )}
              {speech.problem && <span className="warning-text">{speech.problem}</span>}
              {speech.pending && <span className="muted">正在生成，或等你处理，见下面的记录</span>}
              {speech.take && !speech.pending && !speech.problem && (
                <button type="button" disabled={busy || unsaved} onClick={() => void speak([row])}>
                  重做（{formatYuan(speech.cents)}）
                </button>
              )}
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
            disabled={busy || unsaved}
            onClick={() => void speak(missing)}
          >
            生成 {missing.length} 句配音，预计 {formatPrice(total, true)}
          </button>
        )}
        <ScenarioSelect options={SPEECH_SCENARIOS} value={scenario} onChange={setScenario} />
      </div>
    </section>
  );
}

function VideoCard({
  segmentId,
  workId,
  preview,
  jobs,
  unsaved,
  onSubmitted,
}: {
  segmentId: string;
  workId: string;
  preview: SegmentPreview;
  jobs: ShotJobs;
  unsaved: boolean;
  onSubmitted: () => Promise<void>;
}) {
  const [scenario, setScenario] = useState<Scenario>('success');
  const { submit, busy, problem } = useSubmission(`/api/segments/${segmentId}/videos`, onSubmitted);
  const { quote } = preview;
  return (
    <section className="card wide block" aria-label="生成视频">
      <h2>生成视频</h2>
      <PreviewDetails preview={preview} />
      <BudgetSummary budget={jobs.budget} workId={workId} />
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={busy || unsaved || !quote || jobs.budget.limitCents === null}
          onClick={() => void submit({ scenario, fingerprint: quote?.fingerprint })}
        >
          {quote ? `生成视频，预计 ${formatPrice(quote.cents, quote.simulated)}` : '生成视频'}
        </button>
        <ScenarioSelect options={SCENARIOS} value={scenario} onChange={setScenario} />
      </div>
      <p className="muted">可以多次生成，每次都是新的一个任务，费用分别计算。</p>
    </section>
  );
}
