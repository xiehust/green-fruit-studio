import {
  type Character,
  type LineSpeech,
  type Scenario,
  type Shot,
  type ShotJobs,
  SPEECH_SCENARIOS,
  type Take,
} from '@green-fruit/shared';
import { Check, History, Mic, RefreshCw, Upload } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { FreshnessNotice } from '../FreshnessNotice.tsx';
import { MediaPlayer } from '../MediaPlayer.tsx';
import { formatPrice, formatYuan } from '../money.ts';
import { expiredCandidate } from '../NextSteps.tsx';
import { Problem } from '../Problems.tsx';
import { ScenarioSelect } from '../ScenarioSelect.tsx';
import { describeSelection, SelectButton } from '../SelectButton.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { RecordingRules, UploadRecording } from '../UploadRecording.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useSubmission } from '../useSubmission.ts';

/** 每句台词的配音：生成、上传录音、试听和选用。 */
export function SpeechCard({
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
      { what: `${chosen.length} 句配音，${priceOf(chosen)}`, isReal: false },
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
                <span className="muted">正在生成，或等你处理，见“记录”</span>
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
    if (speech.pending) return <span className="muted">正在重做，或等你处理，见“记录”</span>;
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
