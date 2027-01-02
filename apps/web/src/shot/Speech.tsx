import {
  describeDelivery,
  isAutoDelivery,
  type Line,
  type LineSpeech,
  needsPerson,
  type Scenario,
  SPEECH_SCENARIOS,
  type Take,
} from '@green-fruit/shared';
import { Check, History, Mic, RefreshCw, Upload, Wallet } from 'lucide-react';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { FreshnessNotice } from '../FreshnessNotice.tsx';
import { useRealModelConfirm } from '../generate/useRealModelConfirm.ts';
import { JumpButton } from '../JumpButton.tsx';
import { finalPath } from '../links.ts';
import { formatPrice, formatYuan } from '../money.ts';
import { expiredCandidate } from '../NextSteps.tsx';
import type { Offer } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { ScenarioSelect } from '../ScenarioSelect.tsx';
import { describeSelection, SelectButton } from '../SelectButton.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { RecordingRules, UploadRecording } from '../UploadRecording.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useSubmission } from '../useSubmission.ts';
import { useJobs, useShot } from './ShotProvider.tsx';
import { WavePlayer } from './WavePlayer.tsx';

/** 一句已经保存的台词，和它的配音。 */
export interface SpeechRow {
  line: Line;
  speech: LineSpeech;
  name: string;
}

/** 这个镜头的配音：每句的情况，以及提交。上面每一句和下面的按钮共用同一次提交。 */
export function useSpeech() {
  const { shot, characters, jobs, unsaved, stale, read, speechQuoted } = useShot();
  const confirmReal = useRealModelConfirm(shot.work.id, jobs?.budget.limitCents ?? null);
  const [scenario, setScenario] = useState<Scenario>('success');
  const {
    submit,
    busy,
    problem,
    unconfirmed,
    blocked: isUnclear,
  } = useSubmission(`/api/shots/${shot.id}/speech`, jobs?.jobs ?? [], read);
  const rows = shot.lines.flatMap((line): SpeechRow[] => {
    const speech = jobs?.lines.find((one) => one.lineId === line.id);
    const name = characters.find((one) => one.id === line.characterId)?.name ?? '';
    return speech ? [{ line, speech, name }] : [];
  });
  /** 真的配音收费，要有预算上限；模拟的不用。 */
  const lacksBudget = (chosen: readonly SpeechRow[]) =>
    isReal(chosen) && jobs?.budget.limitCents === null;
  async function speak(chosen: readonly SpeechRow[]) {
    const { real } = priceOf(chosen);
    const pay = `花 ${formatYuan(real)} 配音`;
    const model = { label: '真的音色', simulated: !isReal(chosen) };
    const agree = await confirmReal(model, { risks: '', confirm: pay });
    if (!agree) return;
    agree.remember();
    await submit(
      {
        scenario,
        lines: chosen.map(({ speech: { lineId, fingerprint } }) => ({ lineId, fingerprint })),
      },
      { what: `${chosen.length} 句配音，${describePrice(chosen)}`, isReal: isReal(chosen) },
    );
  }
  return {
    rows,
    speak,
    offer: offerOf(rows, busy ? null : speechQuoted),
    blocked: busy || isUnclear || unsaved || stale !== '',
    busy,
    problem,
    unconfirmed,
    lacksBudget,
    scenario,
    setScenario,
  };
}
export type Speech = ReturnType<typeof useSpeech>;

const isReal = (rows: readonly SpeechRow[]) => rows.some(({ speech }) => !speech.simulated);

/** 真的花钱的，和模拟的，各多少分。一个镜头里可能两种都有。 */
function priceOf(rows: readonly SpeechRow[]) {
  const sum = (simulated: boolean) =>
    rows
      .filter(({ speech }) => speech.simulated === simulated)
      .reduce((total, { speech }) => total + speech.cents, 0);
  return { real: sum(false), simulated: sum(true) };
}

function describePrice(rows: readonly SpeechRow[]): string {
  const { real, simulated } = priceOf(rows);
  return isReal(rows) ? `${formatYuan(real)}${describeMix(rows)}` : formatPrice(simulated, true);
}
/** 一起做的里面有几句是模拟的。 */
function describeMix(rows: readonly SpeechRow[]): string {
  const count = rows.filter(({ speech }) => speech.simulated).length;
  return count > 0 ? `，其中 ${count} 句是模拟的` : '';
}

/**
 * 这个镜头全部真的配音，现在各多少钱。每句的“重做”和下面的“生成”共用这一份：任何一句的价格不是人自己改出来的，
 * 就一起停住。已经配好的也算，这样刚交上去、做好了都不算变。
 */
function offerOf(rows: readonly SpeechRow[], quoted: number | null): Offer {
  // 现在做不了的没有按钮，不算。
  const real = rows.filter(({ speech }) => !speech.simulated && !speech.problem);
  return {
    text:
      quoted === null
        ? null
        : real.length > 0
          ? `${real.length} 句真的配音，全做一遍 ${formatYuan(priceOf(real).real)}`
          : '没有要花钱的配音',
    items: real.map(({ line, speech }) => [line.id, speech.voice?.id, speech.cents]),
    isReal: real.length > 0,
    // 音色在角色的页面选，不在这里。
    isPicked: false,
    choice: String(quoted),
    facts: Object.fromEntries(
      real.flatMap(({ line, speech, name }) => [
        [
          `${line.id} voice`,
          { name: `${name}的音色`, value: speech.voice?.name ?? '', basis: speech.voice?.id ?? '' },
        ],
        [`${line.id} price`, { name: `${name}的配音单价`, value: speech.priceNote }],
      ]),
    ),
  };
}

/** 会真的花钱的用付费的按钮，写清金额。 */
function SpeechButton({
  rows,
  speech,
  text,
  before = '',
  plain,
  ...props
}: {
  rows: readonly SpeechRow[];
  speech: Speech;
  /** 做什么，例如“重做”。 */
  text: string;
  /** 写在金额前面的，例如“有影响”。 */
  before?: string;
  /** 模拟的怎样写。 */
  plain: string;
} & Partial<Pick<ComponentProps<typeof Button>, 'size' | 'icon' | 'variant'>>) {
  const real = isReal(rows);
  return (
    <Button
      {...props}
      {...(real ? { variant: 'paid', icon: Wallet } : {})}
      disabled={speech.blocked || speech.lacksBudget(rows)}
      onClick={() => void speech.speak(rows)}
    >
      {real
        ? `${before && `${before}，`}花 ${formatYuan(priceOf(rows).real)}${/^\d/.test(text) ? ' ' : ''}${text}${describeMix(rows)}`
        : plain}
    </Button>
  );
}

/** 台词下面：一起生成、规则和提醒。 */
export function SpeechFooter({ speech }: { speech: Speech }) {
  const { shot, preview } = useShot();
  const jobs = useJobs();
  const { busy, problem, unconfirmed, lacksBudget } = speech;
  // 唱的声音在歌里，不用配音，也不为它催人填预算。
  const rows = speech.rows.filter((row) => !row.speech.sung);
  const sung = speech.rows.length - rows.length;
  const sungNote = sung > 0 && (
    <p className="hint">
      {rows.length === 0 ? '这里的台词都是唱的' : `有 ${sung} 句是唱的`}
      ，声音在歌里，不用配音。在歌里几时唱，
      <Link to={finalPath(shot.episode.id)}>去成片页的“音乐”里改</Link>。
    </p>
  );
  // 照标准音说的用不上配音，不请他花这份钱。
  const isOpened = preview?.opening?.isUsed === true;
  const isSpoken = preview?.speaking?.isUsed === true || isOpened;
  const ready = rows.filter((row) => !row.speech.pending && !row.speech.problem);
  const missing = ready.filter((row) => row.speech.takes.length === 0);
  // 真的有按钮能点的几句。照标准音说、还没有配过的没有，不为它催人填预算。
  const offered = isSpoken ? ready.filter((row) => row.speech.takes.length > 0) : ready;
  // 过期的在各自的提示里重做。有好几句时，才多给一个一起重做的。
  const outdated = ready.filter(
    (row) => !row.speech.take && !remade(row.speech) && row.speech.takes.length > 0,
  );
  // 视频没有过期时，过期的配音可以先放着。
  const settled = jobs.candidates.length > 0 && !expiredCandidate(jobs);
  if (rows.length === 0 && sungNote) return <div className="speech-footer">{sungNote}</div>;
  return (
    <div className="speech-footer">
      {sungNote}
      {isSpoken && (
        <p className="hint">
          这一段{isOpened && '从开场图开始拍，'}
          照标准音说，不用配音，配了也用不上。要照配音拍，在“生成”的
          {isOpened ? '“从哪里开始拍”里改成照老办法拍，再换“台词怎么拍”' : '“台词怎么拍”里换'}。
        </p>
      )}
      {lacksBudget(offered) && <BudgetMissing workId={shot.work.id} paid="真的配音" />}
      {settled && rows.some((row) => row.speech.takes.length > 0 && !row.speech.take) && (
        <p>现在的视频不受影响。要重新生成视频时，才需要处理上面过期的配音。</p>
      )}
      <Problem text={problem} />
      <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
      <div className="actions submit">
        {missing.length > 0 && !isSpoken && (
          <SpeechButton
            rows={missing}
            speech={speech}
            variant="primary"
            icon={Mic}
            text={`生成 ${missing.length} 句配音`}
            plain={`生成 ${missing.length} 句配音，预计 ${describePrice(missing)}`}
          />
        )}
        {outdated.length > 1 && (
          <SpeechButton
            rows={outdated}
            speech={speech}
            icon={RefreshCw}
            before="都有影响"
            text={`${outdated.length} 句一起重做`}
            plain={`都有影响，${outdated.length} 句一起重做，预计 ${describePrice(outdated)}`}
          />
        )}
        {rows.some((row) => row.speech.simulated) && (
          <ScenarioSelect
            options={SPEECH_SCENARIOS}
            value={speech.scenario}
            onChange={speech.setScenario}
          />
        )}
      </div>
      {isReal(rows) && (
        <p className="muted">
          真的声音由 MiniMax 生成，会真的花钱：
          {rows.find((row) => !row.speech.simulated)?.speech.priceNote}
          ，不足一分按一分算。还在排队的能取消，发出去之后不能。怎么念在每句台词下面设，没有设的由它照台词自己来；“语气”只写进视频提示词。
        </p>
      )}
      {rows.some((row) => row.speech.simulated) && (
        <p className="muted">
          {isReal(rows) ? '用模拟音色的几句' : '生成的'}
          是模拟配音：时长按字数算，声音是起伏的单音，不是说话。语气只写进视频提示词，怎么念也用不上。想要真的声音，到角色的页面换一个音色。
        </p>
      )}
      <RecordingRules />
    </div>
  );
}

/** 一句台词的配音：波形、试听、上传录音、选用。 */
export function LineSpeechView({
  row: { line, speech, name },
  color,
  all,
}: {
  row: SpeechRow;
  color: string;
  all: Speech;
}) {
  const { unsaved, refresh, jobs } = useShot();
  const waiting = jobs?.jobs.find((job) => job.lineId === line.id && needsPerson(job));
  const number = all.rows.findIndex((row) => row.line.id === line.id) + 1;
  return (
    <section className="speech-line" aria-label={`第 ${number} 句的配音：${line.text}`}>
      {speech.problem && !speech.sung && (
        <span className="warning-text">
          {speech.problem} <Link to={`/characters/${line.characterId}`}>去{name}的角色页</Link>
        </span>
      )}
      {speech.pending && speech.takes.every((take) => !take.expired) && (
        <span className="muted">{waiting ? '上一次的等你处理' : '正在生成'}</span>
      )}
      {waiting && <JumpButton to={`job-${waiting.id}`}>去处理</JumpButton>}
      <Takes
        speech={speech}
        text={line.text}
        color={color}
        onChanged={refresh}
        upload={
          <UploadRecording
            speech={speech}
            text={line.text}
            disabled={unsaved}
            onChanged={refresh}
          />
        }
        redo={(label, before) =>
          !speech.pending &&
          !speech.problem && (
            <SpeechButton
              rows={[{ line, speech, name }]}
              speech={all}
              size="small"
              icon={RefreshCw}
              text={label}
              {...(before ? { before } : {})}
              plain={`${before ? `${before}，` : ''}${label}（${formatYuan(speech.cents)}）`}
            />
          )
        }
      />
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
  color,
  onChanged,
  redo,
  upload,
}: {
  speech: LineSpeech;
  text: string;
  color: string;
  onChanged: () => Promise<void>;
  /** 重做的按钮。现在不能重做时没有。 */
  redo: (label: string, before?: string) => ReactNode;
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
    if (speech.pending) return <span className="muted">上一次还没有结果，先等它</span>;
    return (
      redo('重做', '有影响') || <span className="muted">有影响的话，先解决上面的问题再重做</span>
    );
  };
  const show = (take: Take) => (
    <article key={take.jobId} className="take" aria-label={`${nameOf(take)}：${text}`}>
      <WavePlayer result={take.result} label={`${nameOf(take)}：${text}`} color={color} />
      <div className="take-row">
        <div className="take-facts">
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
          <span className="muted">
            {nameOf(take)}，{!take.uploaded && `${take.voice}，`}
            {!isAutoDelivery(take.delivery) && `${describeDelivery(take.delivery, take.text)}，`}
            {new Date(take.createdAt).toLocaleString('zh-CN')}，
            {take.uploaded ? '没有花费' : formatPrice(take.costCents, take.simulated)}
            {take === current && selection && `，${describeSelection(selection)}`}
          </span>
        </div>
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
      {take.quiet && (
        <span className="warning-text">几乎听不到声音，可能没有录上。用它之前请先听一遍</span>
      )}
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
      {current ? (
        show(current)
      ) : (
        <span className="muted">{speech.sung ? '唱的，不用配音' : '还没有配音'}</span>
      )}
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
