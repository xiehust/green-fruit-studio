import {
  ACTIVE_STATUSES,
  ATTENTION_STATUSES,
  activityOf,
  type Character,
  type LineSpeech,
  needsPerson,
  type Scenario,
  type SegmentPreview,
  type Shot,
  type ShotJobs,
  SPEECH_SCENARIOS,
  type Take,
  type VideoModelOption,
} from '@green-fruit/shared';
import { Check, History, Mic, RefreshCw, Upload } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { BudgetMissing } from './BudgetSummary.tsx';
import { Candidates } from './Candidates.tsx';
import { FreshnessNotice } from './FreshnessNotice.tsx';
import { GeneratePanel } from './generate/GeneratePanel.tsx';
import { JobCard } from './JobCard.tsx';
import { LoadedView } from './LoadedView.tsx';
import { MediaPlayer } from './MediaPlayer.tsx';
import { describeBoth, formatPrice, formatYuan } from './money.ts';
import { expiredCandidate, NextSteps } from './NextSteps.tsx';
import { Problem } from './Problems.tsx';
import { RefreshProblem } from './RefreshProblem.tsx';
import { ScenarioSelect } from './ScenarioSelect.tsx';
import { describeSelection, SelectButton } from './SelectButton.tsx';
import { RetiredCandidates } from './segment/RetiredCandidates.tsx';
import { UnconfirmedNotice } from './UnconfirmedNotice.tsx';
import { RecordingRules, UploadRecording } from './UploadRecording.tsx';
import { Badge } from './ui/Badge.tsx';
import { Button } from './ui/Button.tsx';
import { Notice } from './ui/Notice.tsx';
import { Panel } from './ui/Panel.tsx';
import { useLatest } from './useLatest.ts';
import { useLoad } from './useLoad.ts';
import { usePolling } from './usePolling.ts';
import { useRefreshOnReturn } from './useRefreshOnReturn.ts';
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
  const waiting = jobs.jobs.find(needsPerson);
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
  const models = useLoad<VideoModelOption[]>('/api/video-models');
  return (
    <LoadedView state={jobs.state} reload={jobs.reload}>
      {(loadedJobs) => (
        <LoadedView state={preview.state} reload={preview.reload}>
          {(loadedPreview) => (
            <LoadedView state={models.state} reload={models.reload}>
              {(loadedModels) => (
                <Production
                  {...props}
                  jobs={{ loaded: loadedJobs, url: jobsUrl }}
                  preview={{ loaded: loadedPreview, url: previewUrl }}
                  models={loadedModels}
                />
              )}
            </LoadedView>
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
  models,
  ...initial
}: Props & {
  jobs: { loaded: ShotJobs; url: string };
  preview: { loaded: SegmentPreview; url: string };
  models: VideoModelOption[];
}) {
  const jobs = useLatest(initial.jobs.loaded, initial.jobs.url);
  const preview = useLatest(initial.preview.loaded, initial.preview.url);
  const { refresh: refreshJobs } = jobs;
  const { refresh: refreshPreview } = preview;
  // 保存后，有了新的配音，或者视频任务有了结果，报价和检查都会变。
  const takes = jobs.latest.lines
    .map((line) => [line.take?.mediaId, line.takes[0]?.jobId].join())
    .join();
  const unfinished = jobs.latest.jobs.filter((job) => ACTIVE_STATUSES.includes(job.status)).length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 这几项变化表示要重新读取
  useEffect(() => {
    void refreshPreview();
  }, [refreshPreview, revision, takes, unfinished]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 变化表示要重新读取
  useEffect(() => {
    void refreshJobs();
  }, [refreshJobs, revision]);
  usePolling(activityOf(jobs.latest.jobs), refreshJobs);

  useEffect(() => onReminders(remindersOf(jobs.latest)), [onReminders, jobs.latest]);
  const videos = jobs.latest.jobs.filter((job) => job.kind === 'video');
  const running = videos.filter((job) => ACTIVE_STATUSES.includes(job.status));
  const generating = running.length > 0;
  const finished = useFinished(generating, jobs.latest.candidates.length);
  const unsettled = videos.find((job) => ATTENTION_STATUSES.includes(job.status));
  const { read: readJobs } = jobs;
  const { read: readPreview } = preview;
  const read = useCallback(async () => {
    const results = await Promise.all([readJobs(), readPreview()]);
    return results.every(Boolean);
  }, [readJobs, readPreview]);
  const refresh = useCallback(async () => {
    await read();
  }, [read]);
  useRefreshOnReturn(refresh);
  const stale = jobs.problem || preview.problem;
  return (
    <>
      <RefreshProblem problem={stale} refresh={refresh} />
      <p className="visually-hidden" aria-live="polite">
        {finished}
      </p>
      {unsaved && (
        <Notice tone="warning">
          <p>右边有没保存的改动。下面检查和生成的都是上次保存的内容，请先保存。</p>
        </Notice>
      )}
      <NextSteps
        jobs={jobs.latest}
        generating={generating}
        unsettled={unsettled}
        workId={shot.work.id}
      />
      <Candidates
        candidates={jobs.latest.candidates}
        selection={jobs.latest.selection}
        segmentId={shot.segment.id}
        expired={expiredCandidate(jobs.latest)}
        running={running}
        onChanged={refresh}
      />
      <RetiredCandidates candidates={jobs.latest.retired} segment={shot.segment} />
      {shot.lines.length > 0 && (
        <SpeechCard
          shot={shot}
          characters={characters}
          jobs={jobs.latest}
          unsaved={unsaved}
          stale={stale !== ''}
          read={read}
          onChanged={refresh}
        />
      )}
      <GeneratePanel
        segmentId={shot.segment.id}
        shotId={shot.id}
        workId={shot.work.id}
        models={models}
        preview={preview.latest}
        budget={jobs.latest.budget}
        jobs={jobs.latest.jobs}
        running={running}
        unsettled={unsettled}
        unsaved={unsaved}
        stale={stale}
        read={read}
      />
      <Panel
        aria-label="这个镜头的生成记录"
        title="生成记录"
        note={`这个镜头一共${describeBoth(jobs.latest.spending)}`}
      >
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
      </Panel>
    </>
  );
}

/** 生成结束时念给读屏软件的一句话。看得见的人从候选里就能看到。 */
function useFinished(generating: boolean, candidates: number): string {
  const [text, setText] = useState('');
  const before = useRef({ generating, candidates });
  useEffect(() => {
    if (before.current.generating && !generating) {
      const isAdded = candidates > before.current.candidates;
      setText(isAdded ? `生成好了，现在有 ${candidates} 个候选` : '生成结束，没有得到新的候选');
    }
    if (generating) setText('');
    // 开始之前有几个，生成途中不更新，结束时才比得出来。
    if (!generating || !before.current.generating) before.current = { generating, candidates };
  }, [generating, candidates]);
  return text;
}

function SpeechCard({
  shot,
  characters,
  jobs,
  unsaved,
  stale,
  read,
  onChanged,
}: {
  shot: Shot;
  characters: Character[];
  jobs: ShotJobs;
  unsaved: boolean;
  /** 没有读到最新的任务，这时不能提交。 */
  stale: boolean;
  read: () => Promise<boolean>;
  onChanged: () => Promise<void>;
}) {
  const [scenario, setScenario] = useState<Scenario>('success');
  const {
    submit,
    busy,
    problem,
    unconfirmed,
    blocked: isUnclear,
  } = useSubmission(`/api/shots/${shot.id}/speech`, jobs.jobs, read);
  const noBudget = jobs.budget.limitCents === null;
  const blocked = busy || isUnclear || unsaved || stale || noBudget;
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
    submit(
      {
        scenario,
        lines: chosen.map(({ speech: { lineId, fingerprint } }) => ({ lineId, fingerprint })),
      },
      `${chosen.length} 句配音，${priceOf(chosen)}`,
    );

  return (
    <Panel id="speech" tabIndex={-1} aria-label="配音" title="配音">
      <p className="muted">
        生成的是模拟配音：时长按字数算，声音是起伏的单音，不是说话。语气只写进视频提示词，不影响配音。
      </p>
      <RecordingRules />
      {noBudget && <BudgetMissing workId={shot.work.id} />}
      {settled && rows.some(({ speech }) => speech.takes.length > 0 && !speech.take) && (
        <p>现在的视频不受影响。要重新生成视频时，才需要处理下面过期的配音。</p>
      )}
      <ul className="speech-lines">
        {rows.map((row) => {
          const { line, speech, name } = row;
          return (
            <li key={line.id} className="speech-line" aria-label={`配音：${line.text}`}>
              <p className="speech-text">
                <span className="muted">{name}</span> {line.text}
              </p>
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
                onChanged={onChanged}
                upload={
                  <UploadRecording
                    speech={speech}
                    text={line.text}
                    disabled={unsaved}
                    onChanged={onChanged}
                  />
                }
                redo={(label) =>
                  !speech.pending &&
                  !speech.problem && (
                    <Button
                      size="small"
                      icon={RefreshCw}
                      disabled={blocked}
                      onClick={() => void speak([row])}
                    >
                      {label}（{formatYuan(speech.cents)}）
                    </Button>
                  )
                }
              />
            </li>
          );
        })}
      </ul>
      <Problem text={problem} />
      <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
      <div className="actions submit">
        {missing.length > 0 && (
          <Button
            variant="primary"
            icon={Mic}
            disabled={blocked}
            onClick={() => void speak(missing)}
          >
            生成 {missing.length} 句配音，预计 {priceOf(missing)}
          </Button>
        )}
        {outdated.length > 1 && (
          <Button icon={RefreshCw} disabled={blocked} onClick={() => void speak(outdated)}>
            都有影响，{outdated.length} 句一起重做，预计 {priceOf(outdated)}
          </Button>
        )}
        <ScenarioSelect options={SPEECH_SCENARIOS} value={scenario} onChange={setScenario} />
      </div>
    </Panel>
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
  upload,
}: {
  speech: LineSpeech;
  text: string;
  onChanged: () => Promise<void>;
  /** 重做的按钮。现在不能重做时没有。 */
  redo: (label: string) => ReactNode;
  /** 上传录音的按钮，什么时候都有。 */
  upload: ReactNode;
}) {
  const { takes, selection, currentId, lineId } = speech;
  const nameOf = (take: Take) => `配音候选 ${takes.length - takes.indexOf(take)}`;
  const current = takes.find((take) => take.jobId === currentId);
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
        {take === current && selection && (
          <Badge tone="ok" icon={Check}>
            已选用
          </Badge>
        )}
        {take === current && !selection && !take.expired && (
          <Badge tone="ok">{take.uploaded ? '自动用录音' : '自动用最新的'}</Badge>
        )}
        {take.uploaded && <Badge icon={Upload}>自己上传</Badge>}
        {take.expired && (
          <Badge tone="warn" icon={History}>
            可能过期
          </Badge>
        )}
        <MediaPlayer result={take.result} label={`${nameOf(take)}：${text}`} />
        {take.quiet && (
          <span className="warning-text">几乎听不到声音，可能没有录上。用它之前请先听一遍</span>
        )}
        <span className="muted">
          {!take.uploaded && `${take.voice}，`}
          {new Date(take.createdAt).toLocaleString('zh-CN')}，
          {take.uploaded ? '没有花费' : formatPrice(take.costCents, take.simulated)}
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
    <div className="stack">
      {fresh && (
        <Notice tone="success">
          <p>
            <strong>已经有新的配音，请选用它。</strong>选用过的不会自动换掉。
          </p>
          {show(fresh)}
        </Notice>
      )}
      {current ? show(current) : <span className="muted">还没有配音</span>}
      <div className="actions">
        {/* 位置固定，有了第一个配音之后，上传的提示和重试还在。 */}
        {current && !current.expired && redo(current.uploaded ? '生成配音' : '重做')}
        {upload}
      </div>
      {others.length > 0 && (
        // 刚传的、刚生成的不会自动换上选用的，展开才看得到。
        <details open={others[0] === takes[0]}>
          <summary>其他 {others.length} 个配音候选</summary>
          <div className="stack below">{others.map(show)}</div>
        </details>
      )}
    </div>
  );
}
