import {
  BATCH_CANDIDATES_MAX,
  type BatchBasis,
  type BatchChoice,
  type BatchItem,
  type BatchOptions,
  type BatchQuote,
  type BatchScope,
  describePaidItems,
  FIRST_FRAME_MODEL,
  VIDEO_MODE_LABELS,
  VIDEO_MODES,
  type VideoMode,
  type VideoModelOption,
} from '@green-fruit/shared';
import { Info, RotateCw, Sparkles, Wallet } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { MachineStatus } from '../generate/MachineStatus.tsx';
import { useRealModelConfirm } from '../generate/useRealModelConfirm.ts';
import { UnavailableModels } from '../generate/VideoModels.tsx';
import { LoadedView, LoadFailure } from '../LoadedView.tsx';
import { FREE_NOTE, formatPrice, formatYuan } from '../money.ts';
import {
  type Agreed,
  type Basis,
  type Facts,
  nothingToPay,
  type Offer,
  PriceHold,
  type PriceMemory,
  PriceMemoryContext,
} from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { usePlace } from '../shell/place.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Checkbox, Segmented } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLoad } from '../useLoad.ts';
import { useSubmission } from '../useSubmission.ts';
import { BatchList } from './BatchList.tsx';
import { CancelBatch, SubmittedBatch } from './BatchProgress.tsx';
import { type Carried, carriedAfter, carriedOf, carry, carrySeen, optionsOf } from './carried.ts';
import { UnsavedChoice, useUnsavedChoice } from './UnsavedChoice.tsx';
import { useBatchQuote } from './useBatchQuote.ts';
import { countLater, describeCount, describeLeft, describeProgress, voicesIn } from './words.ts';

export interface BatchDialogProps {
  open: boolean;
  onClose: () => void;
  /** 例如“补齐第 1 场”。 */
  title: string;
  scope: BatchScope;
  /** 打开时先选好什么，例如只做配音 { video: false }。不写就配音和视频都补齐。 */
  initial?: Partial<BatchChoice>;
  /** 提交或取消之后，不管成不成功都调用，页面要重新读取进展。 */
  onChanged: () => void;
}

/**
 * 一次给很多镜头配音、出视频：选范围和做法，看每一段多少钱、总价和预算，确认一次就提交。画布和分镜页共用。
 *
 * 要一直放在页面里，用 open 控制显示：没收到回答时关掉再打开，仍然记得上次那一份还没有弄清。
 */
export function BatchDialog(props: BatchDialogProps) {
  const [opened, setOpened] = useState(false);
  if (props.open && !opened) setOpened(true);
  // 打开过才开始读取。
  return opened && <Loaded {...props} />;
}

const DEFAULTS: BatchChoice = {
  fromOpenings: false,
  speech: true,
  video: true,
  remakeExpired: false,
  candidates: 1,
  videoModel: null,
  mode: null,
};

/** 交上去的那一次。 */
interface Sent {
  /** 只配了音，配音好了之后还要再来一次的有几段。 */
  later: number;
  /** 留给下一次的做法。 */
  next: Carried | null;
}

const startWith = (initial: Partial<BatchChoice> | undefined, carried: Carried | null) => ({
  ...DEFAULTS,
  ...initial,
  ...(carried && optionsOf(carried)),
});

function Loaded({ open, onClose, title, scope, initial, onChanged }: BatchDialogProps) {
  const models = useLoad<VideoModelOption[]>('/api/video-models');
  /** 第一步选的做法，这次带过来的。不算人这次亲手选的。 */
  const [carried, setCarried] = useState(() => carriedOf(scope));
  const [choice, setChoice] = useState<BatchChoice>(() => startWith(initial, carried));
  /** 视频模型是人这次打开之后亲手选的。 */
  const [isModelPicked, setModelPicked] = useState(false);
  /** 带着第一步的选择打开时，付费按钮要和第一步的比，见 PriceHold。 */
  const price: PriceMemory = useRef(null);
  /** 勾掉的段。 */
  const [excluded, setExcluded] = useState<string[]>(() => [...(carried?.exclude ?? [])]);
  /** 第一步选的模型后来没有了。 */
  const [isModelGone, setModelGone] = useState(false);
  /** 刚刚提交成功的那一次。 */
  const [submitted, setSubmitted] = useState<string | null>(null);
  /** 刚才那一次是怎么选的，以及其中只配了音的有几段。 */
  const [sent, setSent] = useState<Sent | null>(null);
  const options: BatchOptions = { scope, ...choice, exclude: excluded };
  const scopeKey = JSON.stringify(scope);
  const { quote, isCurrent, failure, read } = useBatchQuote(options, open);
  const readAll = useCallback(async () => {
    const isRead = await read();
    onChanged();
    return isRead;
  }, [read, onChanged]);
  const unsaved = useUnsavedChoice(quote, open, read);
  const submission = useSubmission(
    '/api/batches',
    quote?.recent ?? [],
    readAll,
    setSubmitted,
    JSON.stringify(quote?.budget),
  );
  const { unconfirmed, blocked, settle } = submission;
  const landed = unconfirmed?.state === 'landed' ? unconfirmed.requestId : null;
  const requestId = submitted ?? landed;
  const later = sent?.later ?? 0;
  const { workId } = usePlace();
  const isQuoting = open && requestId === null;
  const requote = useCallback(async () => (open ? read() : true), [open, read]);
  const affects = changesInWork(workId, 'works', 'settings', 'shots', 'jobs', 'choices', 'models');
  useKeepFresh(requote, (change) => isQuoting && affects(change), { loaded: quote });
  // 真的交上去了才记。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 每交上去一次只记一次
  useEffect(() => {
    if (requestId && sent) carry(scope, sent.next);
  }, [requestId]);

  // 第一步选的模型，更新之后可能没有了，报价就一直读不到。改成没有选过的，价格仍然和第一步的比。
  const isGone =
    !quote &&
    failure?.code === 'invalid_input' &&
    carried?.videoModel != null &&
    choice.videoModel === carried.videoModel;
  useEffect(() => {
    if (!isGone || !carried) return;
    const next = { ...carried, videoModel: null, agreed: null };
    carry(scope, next);
    setCarried(next);
    setChoice((now) => ({ ...now, videoModel: null }));
    setModelGone(true);
  }, [isGone, carried, scope]);
  /** 打开时是怎么选的。下次打开又是这样。 */
  const start = JSON.stringify({
    ...{ scope, ...startWith(initial, carried) },
    exclude: carried?.exclude ?? [],
  });
  const onSeen = useCallback(
    (seen: Agreed) => carrySeen(JSON.parse(scopeKey) as BatchScope, seen, start),
    [scopeKey, start],
  );

  function close() {
    unsaved.reset();
    // 还没有弄清的那一份要记着，再打开时接着处理；其余的下次重新选。
    if (!blocked) {
      const next = carriedOf(scope);
      setCarried(next);
      setChoice(startWith(initial, next));
      setModelPicked(false);
      price.current = null;
      setExcluded([...(next?.exclude ?? [])]);
      setModelGone(false);
      setSubmitted(null);
      settle();
    }
    onClose();
  }
  const content = () => {
    if (requestId) {
      return (
        <>
          {landed && <UnconfirmedNotice unconfirmed={unconfirmed} busy={false} />}
          <SubmittedBatch requestId={requestId} onChanged={onChanged} />
          {later > 0 && (
            <Notice tone="info">
              <p>
                <strong>还有第二步。</strong>
                {`配音好了之后不会自动出视频，要再点一次“补齐”，看过价格再出这 ${later} 段的视频。`}
              </p>
            </Notice>
          )}
          <div className="dialog-actions">
            <Button
              onClick={() => {
                price.current = null;
                // 还有第二步的，和关掉再打开一样：模型不算这次亲手选的，看到真的价格时要停。
                const next = carriedOf(scope);
                setCarried(next);
                if (next) {
                  setModelPicked(false);
                  setExcluded((now) => [...new Set([...now, ...next.exclude])]);
                }
                setSubmitted(null);
                settle();
                void read();
              }}
            >
              再看还能做什么
            </Button>
            <Button variant="primary" onClick={close}>
              关掉
            </Button>
          </div>
        </>
      );
    }
    if (!quote && failure) return <LoadFailure failure={failure} reload={() => void read()} />;
    if (!quote) return <p className="loading">正在算价格…</p>;
    // 第一步多半是模拟的配音。这一次变成真的花钱时，先停住说明，不能因为选过就直接能付。
    if (carried && !price.current) {
      price.current = carried.agreed ?? seenInFirstStep(carried, quote, options);
    }
    return (
      <LoadedView state={models.state} reload={models.reload}>
        {(loaded) => (
          <div className="batch">
            <Choices
              choice={choice}
              models={loaded}
              quote={quote}
              onChange={(next) => {
                if (next.videoModel !== choice.videoModel) setModelPicked(true);
                setChoice(next);
              }}
            />
            {isModelGone ? (
              <p className="muted">
                第一步选的视频模型已经没有了，现在按每段自己的算，可以重新选。
              </p>
            ) : (
              carried && (
                <p className="muted">
                  上面的做法是第一步选的，这次接着用，可以改。
                  {carried.exclude.length > 0 && '第一步已经再出过视频的先勾掉了。'}
                </p>
              )
            )}
            {quote.queued.map((batch) => (
              <section key={batch.requestId} className="batch-queued" aria-label="还在排队的一批">
                <p>
                  {timeOf(batch.createdAt)} 提交的 {batch.jobs} 个任务：{describeProgress(batch)}。
                  {batch.free
                    ? '不另外计费'
                    : `占用和花掉 ${formatPrice(batch.costCents, batch.simulated)}`}
                </p>
                <CancelBatch batch={batch} onChanged={readAll} />
              </section>
            ))}
            <BatchList quote={quote} excluded={excluded} onExclude={setExcluded} />
            <div className="batch-bottom">
              <UnsavedChoice choice={unsaved} />
              <PriceMemoryContext value={carried ? price : null}>
                <Footer
                  quote={quote}
                  options={options}
                  models={loaded}
                  isCurrent={isCurrent && !unsaved.isAsking}
                  failure={failure?.message ?? ''}
                  submission={submission}
                  read={read}
                  isModelPicked={isModelPicked}
                  onSubmit={setSent}
                  carried={carried}
                  onSeen={carried ? onSeen : undefined}
                />
              </PriceMemoryContext>
            </div>
          </div>
        )}
      </LoadedView>
    );
  };
  return (
    <Modal open={open} onClose={close} title={title} wide>
      {open && content()}
    </Modal>
  );
}

/** 不是今天的要写日期，停在队里的可能是几天前交的。 */
function timeOf(time: string): string {
  const at = new Date(time);
  const isToday = at.toDateString() === new Date().toDateString();
  return at.toLocaleString('zh-CN', {
    ...(isToday ? {} : { month: 'numeric', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}

function Choices({
  choice,
  models,
  quote,
  onChange,
}: {
  choice: BatchChoice;
  models: VideoModelOption[];
  quote: BatchQuote;
  onChange: (choice: BatchChoice) => void;
}) {
  const set = (changes: Partial<BatchChoice>) => onChange({ ...choice, ...changes });
  /** 从开场图开始拍的，别的模型选了也用不上。 */
  const usable = choice.fromOpenings ? models.filter(({ id }) => id === FIRST_FRAME_MODEL) : models;
  return (
    <div className="batch-choices">
      {choice.fromOpenings && (
        <p className="muted batch-about">
          从各自选好的开场图开始拍，照别的图、照老办法拍过的也再拍一个；照现在这张拍过的不拍。
        </p>
      )}
      <fieldset className="field">
        <legend>{choice.fromOpenings ? '要不要重拍' : '补齐什么'}</legend>
        <div className="batch-checks">
          {!choice.fromOpenings && (
            <>
              <Checkbox checked={choice.speech} onChange={(speech) => set({ speech })}>
                还没有的配音
              </Checkbox>
              <Checkbox checked={choice.video} onChange={(video) => set({ video })}>
                还没有的视频
              </Checkbox>
            </>
          )}
          <Checkbox
            checked={choice.remakeExpired}
            onChange={(remakeExpired) => set({ remakeExpired })}
          >
            可能过期的也再做一个
            {quote.expired > 0 && <span className="muted">（有 {quote.expired} 段）</span>}
          </Checkbox>
        </div>
      </fieldset>
      {choice.video && (
        <>
          <Segmented
            label="每段出几个候选"
            value={String(choice.candidates)}
            options={Array.from({ length: BATCH_CANDIDATES_MAX }, (_, index) => ({
              value: String(index + 1),
              label: `${index + 1} 个`,
            }))}
            onChange={(value) => set({ candidates: Number(value) })}
          />
          <Select
            label="视频模型"
            value={choice.videoModel ?? ''}
            options={[
              { value: '', label: '按每段现在选的' },
              ...usable.map(({ id, label, available }) => ({
                value: id,
                label: available ? label : `${label}（现在不能选）`,
                disabled: !available,
              })),
            ]}
            onChange={(value) => set({ videoModel: value || null })}
            hint="只管这一次，不改每段自己的选择"
          />
          {!choice.fromOpenings && (
            <Select
              label="生成方式"
              value={choice.mode ?? ''}
              options={[
                { value: '', label: '按作品默认的' },
                ...VIDEO_MODES.map((mode) => ({ value: mode, label: VIDEO_MODE_LABELS[mode] })),
              ]}
              onChange={(value: VideoMode | '') => set({ mode: value || null })}
              hint="模型没有这种方式时，用它自己的"
            />
          )}
          <UnavailableModels models={usable} />
        </>
      )}
    </div>
  );
}

const labelOf = ({ shots }: Pick<BatchBasis, 'shots'>) =>
  `镜头 ${shots.map(({ number }) => number).join('、')}`;

/** 每段自己的模型和生成方式。这次统一选了的，它不起作用。 */
const factsOf = ({ basis }: BatchQuote, { videoModel, mode }: BatchOptions): Facts =>
  Object.fromEntries(
    basis.flatMap((one) => [
      [
        `${one.segmentId} model`,
        {
          name: `${labelOf(one)} 的视频模型`,
          value: one.modelLabel,
          isUnused: videoModel != null,
        },
      ],
      [
        `${one.segmentId} mode`,
        {
          name: `${labelOf(one)} 的生成方式`,
          value: VIDEO_MODE_LABELS[one.mode],
          isUnused: mode != null,
        },
      ],
    ]),
  );

/** 别处改没改过，看服务器给的指纹；这里再写上看得出来的几样，用来说明变了什么。 */
function basisOf({ basis, items, blocked }: BatchQuote): Basis {
  const videoOf = new Map(items.map(({ segmentId, video }) => [segmentId, video]));
  const stuck = new Set(blocked.map(({ segmentId }) => segmentId));
  return Object.fromEntries(
    basis.map((one) => {
      const name = labelOf(one);
      const video = videoOf.get(one.segmentId);
      const details: Record<string, Facts[string]> = {};
      if (video) details.seconds = { name: `${name} 的时长`, value: `${video.seconds} 秒` };
      if (video || stuck.has(one.segmentId)) {
        details.able = { name: `${name} 的视频`, value: video ? '能做' : '不能做' };
      }
      return [one.segmentId, { name, fingerprint: one.fingerprint, details }];
    }),
  );
}

/** 打开之后，要做的里面哪些改过画面和台词。价格没有变时按钮不会停住，所以在旁边提一句。 */
function useEdited(basis: readonly BatchBasis[], chosen: readonly BatchItem[]): BatchBasis[] {
  const [first, setFirst] = useState<Readonly<Record<string, string>>>({});
  const added = basis.filter(({ segmentId }) => first[segmentId] === undefined);
  if (added.length > 0) {
    const entries = added.map((one) => [one.segmentId, one.contentFingerprint]);
    setFirst({ ...first, ...Object.fromEntries(entries) });
  }
  const doing = new Set(chosen.map(({ segmentId }) => segmentId));
  return basis.filter(({ segmentId, contentFingerprint }) => {
    const before = first[segmentId];
    return doing.has(segmentId) && before !== undefined && before !== contentFingerprint;
  });
}

const describeEdited = (edited: readonly BatchBasis[]) =>
  edited.length > 3
    ? `${edited.slice(0, 3).map(labelOf).join('，')}等 ${edited.length} 段的`
    : `${edited.map(labelOf).join('，')} 的`;

/** 第一步看过的那一份。各段的内容按现在的算：配音本来就会变，不用说成是别处改的。 */
const seenInFirstStep = ({ seen }: Carried, quote: BatchQuote, options: BatchOptions) => ({
  ...nothingToPay(seen),
  facts: factsOf(quote, options),
  basis: basisOf(quote),
});

function Footer({
  quote,
  options,
  models,
  isCurrent,
  failure,
  submission,
  read,
  isModelPicked,
  onSubmit,
  carried,
  onSeen,
}: {
  quote: BatchQuote;
  options: BatchOptions;
  models: VideoModelOption[];
  /** 价格就是按现在的选项算的。 */
  isCurrent: boolean;
  failure: string;
  submission: ReturnType<typeof useSubmission>;
  read: () => Promise<boolean>;
  isModelPicked: boolean;
  /** 要提交了。 */
  onSubmit: (sent: Sent) => void;
  carried: Carried | null;
  onSeen: ((seen: Agreed) => void) | undefined;
}) {
  const { simulated, real, budget, submitMinutes, fingerprint, workId } = quote;
  const { submit, busy, problem, unconfirmed, blocked } = submission;
  const confirm = useConfirm();
  const confirmReal = useRealModelConfirm(workId, budget.limitCents);
  const isReal = real.cents > 0;
  const chosen = quote.items.filter(({ included }) => included);
  const hasRealSpeech = chosen.some(({ speech }) => (speech?.real.lines ?? 0) > 0);
  /** 真的生成的全部用自己部署的模型。 */
  const isFree =
    real.jobs > 0 &&
    !hasRealSpeech &&
    chosen.every(({ video }) => !video || video.simulated || video.free);
  /** 可能用到几台机器，各看各的。 */
  const ownModels = [
    ...new Set(chosen.flatMap(({ video }) => (video?.free && !video.simulated ? video.model : []))),
  ];
  const isShort = [simulated, real].some(
    ({ leftCents, cents }) => cents > 0 && (leftCents ?? 0) < 0,
  );
  const count = describeCount(quote);
  const later = countLater(quote);
  const price = [
    real.jobs > 0 && formatPrice(real.cents, false, isFree),
    simulated.jobs > 0 && formatPrice(simulated.cents, true),
  ]
    .filter(Boolean)
    .join('，另有 ');
  const edited = useEdited(quote.basis, chosen);
  const offer: Offer = {
    // 没有要做的时，不算看过一个价格。
    text: isCurrent && fingerprint ? `${count}${voicesIn(quote)}，${price}` : null,
    items: chosen.map(({ segmentId, speech, video }) => [segmentId, speech, video]),
    isReal,
    choice: JSON.stringify(options),
    // 第一步带过来的不算，那时多半还是模拟的。
    // 真的配音由角色的音色决定，也不是在这里选的。
    isPicked:
      isModelPicked &&
      !hasRealSpeech &&
      options.videoModel != null &&
      chosen.every(({ video }) => !video || video.simulated || video.model === options.videoModel),
    facts: factsOf(quote, options),
    basis: basisOf(quote),
  };
  /** 收费的是哪几个。全部不收费的为空，不用预算。 */
  const paid = describePaidItems(quote);
  const needsBudget = paid !== '' && budget.limitCents === null;
  const disabled = busy || blocked || !isCurrent || !fingerprint || isShort || needsBudget;

  async function generate() {
    if (!fingerprint) return;
    const realItem = chosen.find(({ video }) => video && !video.simulated && !video.free);
    const warned = chosen.filter(
      ({ video, warnings }) => video && !video.simulated && warnings.length > 0,
    );
    const [first] = warned;
    const risks = first
      ? `有 ${warned.length} 段要注意，例如镜头 ${first.shots[0]?.number}：${first.warnings[0]?.text}。`
      : '';
    const pay = `${risks ? '仍然' : ''}花 ${formatYuan(real.cents)} 生成`;
    const video = models.find(({ id }) => id === realItem?.video?.model);
    const model = video ?? (hasRealSpeech ? { label: '真的音色', simulated: false } : undefined);
    const agree = await confirmReal(model, { risks, confirm: pay });
    if (!agree) return;
    if (isReal && risks && !agree.asked) {
      const title = `要花 ${formatYuan(real.cents)} 生成吗？`;
      if (!(await confirm({ title, body: risks, confirm: pay, paid: true }))) return;
    }
    agree.remember();
    const what = `${count}，${price}`;
    onSubmit({ later, next: carriedAfter(carried, options, quote, what) });
    await submit({ ...options, fingerprint }, { what, isReal });
  }

  return (
    <footer className="batch-footer">
      {needsBudget && <BudgetMissing workId={workId} paid={paid} onSaved={read} />}
      <Problem text={problem} />
      <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
      {failure && !blocked && (
        <Notice tone="warning">
          <p>没有读到最新的价格，先不能提交：{failure}</p>
          <div className="actions">
            <Button size="small" icon={RotateCw} onClick={() => void read()}>
              重新读取
            </Button>
          </div>
        </Notice>
      )}
      {isFree && ownModels.map((model) => <MachineStatus key={model} model={model} />)}
      <PriceHold offer={offer} onSeen={onSeen}>
        {edited.length > 0 && (
          <p role="status" className="batch-edited">
            <Info size={15} aria-hidden />
            {describeEdited(edited)}内容刚改过，会按改过的做。
          </p>
        )}
        <div className="batch-total">
          <div aria-live="polite">
            {[
              { label: isFree ? '自己的机器' : '真实花费', total: real, isSimulated: false },
              { label: '预计', total: simulated, isSimulated: true },
            ].map(
              ({ label, total, isSimulated }) =>
                total.jobs > 0 && (
                  <p key={label}>
                    {label}{' '}
                    <strong>{formatPrice(total.cents, isSimulated, !isSimulated && isFree)}</strong>
                    {total.speechCents > 0 && total.videoCents > 0 && (
                      <span className="muted">
                        ：配音 {formatYuan(total.speechCents)}，视频 {formatYuan(total.videoCents)}
                      </span>
                    )}
                    {total.imageCents > 0 && (
                      <span className="muted">，其中参考图 {formatYuan(total.imageCents)}</span>
                    )}
                    {isFree && !isSimulated && (
                      <span className="muted">。{FREE_NOTE}。一次只做一条，多的排队</span>
                    )}
                    {budget.limitCents !== null && total.cents > 0 && (
                      <span className={(total.leftCents ?? 0) < 0 ? 'warning-text' : 'muted'}>
                        。{describeLeft(total)}
                      </span>
                    )}
                  </p>
                ),
            )}
            {later > 0 && (
              <p>
                <strong>分两步：</strong>
                {`这次先配音。配音好了才知道视频多少钱，到时再点一次“补齐”，出这 ${later} 段的视频。`}
              </p>
            )}
            {!fingerprint && <p className="muted">没有要做的。</p>}
            {submitMinutes !== null && (
              <p className="muted">
                {`供应商限制每分钟提交几次，全部交上去大约要 ${submitMinutes} 分钟。还没交的可以取消，交上去之后不能取消。`}
              </p>
            )}
          </div>
          <Button
            size="large"
            variant={isReal ? 'paid' : 'primary'}
            icon={isReal ? Wallet : Sparkles}
            disabled={disabled}
            onClick={() => void generate()}
          >
            {isReal
              ? `花 ${formatYuan(real.cents)} 做 ${count}`
              : fingerprint
                ? `做 ${count}，${isFree ? price : `预计 ${formatPrice(simulated.cents, true)}`}`
                : '没有要做的'}
          </Button>
        </div>
      </PriceHold>
    </footer>
  );
}
