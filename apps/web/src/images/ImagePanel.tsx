import {
  activityOf,
  IMAGE_TARGET_LABELS,
  type ImageCandidate,
  type ImageGeneration,
  type ImageSubmission,
  type ImageTarget,
  type Job,
  type ManualPrompt,
  needsPerson,
  needsWriting,
  type Reference,
  type Scenario,
  type SheetChoice,
  TARGETS_OF,
} from '@green-fruit/shared';
import { RotateCw } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { JobCard } from '../JobCard.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { formatPrice, formatYuan } from '../money.ts';
import type { Offer } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { changesOf, plainJobsIn, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { useSubmission } from '../useSubmission.ts';
import { GenerateBar, type Plan } from './GenerateBar.tsx';
import { PromptSection } from './PromptSection.tsx';
import { Results } from './Results.tsx';
import { usePayConfirm } from './usePayConfirm.ts';
import { modelFacts, unitOf } from './words.ts';

interface Props {
  reference: Reference;
  url: string;
  /** 描述有没保存的修改，出图用的会是旧内容。 */
  unsaved: boolean;
  /** 在这一页保存过几次描述。之后变了的价格是人自己改出来的。 */
  saves: number;
  /** 图位变了之后重新读取。 */
  onChanged: () => Promise<void>;
}

/** 造型页和地点页的主要内容：左边是图位（children），右边出图，下面是出好的图，提示词收在最后。 */
export function ImagePanel({ children, ...props }: Props & { children: ReactNode }) {
  const url = `${props.url}/image-generation`;
  const { state, reload } = useLoad<ImageGeneration>(url);
  return (
    <div className="image-desk">
      {children}
      <LoadedView state={state} reload={reload}>
        {(loaded) => <Loaded {...props} loaded={loaded} stateUrl={url} />}
      </LoadedView>
    </div>
  );
}

function Loaded({
  reference,
  url,
  unsaved,
  saves,
  onChanged,
  loaded,
  stateUrl,
}: Props & { loaded: ImageGeneration; stateUrl: string }) {
  const { latest, read: readLatest, problem: stale } = useLatest(loaded, stateUrl);
  const { jobs, model, writer, draft, budget } = latest;
  // 保存了描述，或者换过图位里的图，报价和照着哪张图画都会变。
  const revision = [reference.version, reference.characterAppearance, reference.status]
    .concat(reference.images.map(({ id }) => id))
    .join();
  /** 读到的报价是第几次保存之后的。 */
  const [quotedSaves, setQuotedSaves] = useState(saves);
  const now = useRef(saves);
  useLayoutEffect(() => {
    now.current = saves;
  }, [saves]);
  /** 真的读到了，才算按那次保存的内容算过。 */
  const read = useCallback(async () => {
    const saved = now.current;
    const isRead = await readLatest();
    if (isRead) setQuotedSaves((before) => Math.max(before, saved));
    return isRead;
  }, [readLatest]);
  const refresh = useCallback(async () => {
    await read();
  }, [read]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 和 saves 变化表示要重新读取
  useEffect(() => {
    void refresh();
  }, [refresh, revision, saves]);
  usePolling(activityOf(jobs), refresh);
  const isJob = plainJobsIn(reference.work.id);
  const isPrice = changesOf('works', 'models');
  // 在别的窗口设好了预算、换了模型，也要看到。图位和描述变了的，上面跟着 reference 重新读。
  useKeepFresh(read, (change) => isJob(change) || isPrice(change), { loaded });

  const [target, setTarget] = useState<ImageTarget>(TARGETS_OF[reference.kind][0] ?? 'sheet');
  const [count, setCount] = useState('3');
  const [scenario, setScenario] = useState<Scenario>('success');
  const quote = latest.targets.find((one) => one.target === target);

  // undefined 表示没有动过，用服务器上最近一次用的；null 表示改回自动的。
  const [edited, setEdited] = useState<ManualPrompt | null>();
  const [picked, setPicked] = useState<SheetChoice | null>();
  const [note, setNote] = useState('');
  /** 去掉的参考图。 */
  const [without, setWithout] = useState<readonly string[]>([]);
  /** 接着带上哪一次说过的要求。默认不带，按描述画。 */
  const [carrying, setCarrying] = useState<string | null>(null);
  /** 正在看哪一张。没有选时看最新的。 */
  const [selected, setSelected] = useState<string | null>(null);
  const manual = edited === undefined ? draft.manual : edited;
  const sheetPick = picked === undefined ? draft.picked : picked;
  const { requested } = draft;
  const carried = manual === null && requested?.jobId === carrying ? requested : null;
  /** 现在出图会用的、自动整理好的英文。还要先整理时为 null。 */
  const ready = manual ? null : (carried ?? (draft.auto?.current ? draft.auto : null));
  const sheet = sheetPick ?? carried?.sheet ?? draft.sheet;
  useUnsaved(Boolean(edited) || note !== '');

  const confirmPay = usePayConfirm(latest, reference.work.id);
  const confirm = useConfirm();
  /** 刚提交的是照着某一张改，还是上面的按钮。没收到回答、再试的也是同一份。 */
  const isRevision = useRef(false);
  /** 在这里提交过几次。 */
  const [submissions, setSubmissions] = useState(0);
  const budgetKey = JSON.stringify(budget);
  const onImages = () => {
    setSubmissions((times) => times + 1);
    setSelected(null);
    if (isRevision.current) return setNote('');
    setEdited(undefined);
    setPicked(undefined);
  };
  const images = useSubmission(`${url}/generated-images`, jobs, read, onImages, budgetKey);
  const onPrompts = () => setSubmissions((times) => times + 1);
  const prompts = useSubmission(`${url}/image-prompts`, jobs, read, onPrompts, budgetKey);
  const blocked = stale !== '' || images.blocked || prompts.blocked;
  const busy = images.busy || prompts.busy;
  const isWriting = jobs.some((job) => job.kind === 'image_prompt' && activityOf([job]) !== null);

  const isReal = !model.simulated;
  const isDirect = model.language === 'zh';
  const unit = unitOf(target);
  const references = quote?.references ?? [];
  const removed = references.filter(({ mediaId }) => without.includes(mediaId));
  /** 每张多少分。照着一张改时只带那一张。 */
  const centsOf = (revising: boolean) =>
    revising
      ? (quote?.reviseCents ?? 0)
      : (quote?.cents ?? 0) - (quote?.referenceCents ?? 0) * removed.length;
  // 正在提交、正在整理时按钮本来就停用，这时的价格不算人看过的。
  const isQuoted = quotedSaves === saves && !busy && !isWriting;
  /** 这样出图要花多少，要不要先整理英文，为什么现在不能。 */
  function plan(revising: boolean): Plan {
    const isToWrite = needsWriting({
      simulated: model.simulated,
      manual: manual !== null,
      revising: revising && !isDirect,
      current: ready !== null,
    });
    // 去掉参考图是人自己改的，不算单价变了。
    const each = (revising ? quote?.reviseCents : quote?.cents) ?? 0;
    const imageCents = centsOf(revising) * Number(count);
    const writingCents = isToWrite ? (writer?.cents ?? 0) : 0;
    const isUnsaved = manual === null && unsaved && !revising;
    const obstacle =
      latest.sourceProblem ??
      // 写了还没保存时，服务器看到的仍是空的，会说“先写描述”，所以先说这个。
      (isUnsaved ? '描述有没保存的修改，请先在右边保存' : null) ??
      quote?.problem ??
      (isToWrite && writer?.problem ? `${writer.problem}` : null) ??
      (isToWrite && !writer
        ? revising
          ? '还没有选语言模型，不能按中文的要求改'
          : '还没有选语言模型，不能自动整理成英文'
        : null);
    return {
      ...{ each, isToWrite, imageCents, writingCents, obstacle },
      cents: imageCents + writingCents,
      disabled: obstacle !== null || blocked || busy || !isQuoted || budget.limitCents === null,
    };
  }
  /** 不是人在这里改出来的价格，付费按钮先停住。source 是照着哪一张改，没有时为 null。 */
  const offer = (isRevising: boolean, plan: Plan, source: string | null): Offer => {
    // 照着一张改时不带别的参考图。
    const sent = isRevising ? [] : references;
    /** 人做了这些，就可能要重新整理英文，或者不用了。 */
    const writing = [Boolean(edited), edited === null, carried?.jobId, submissions, saves];
    return {
      text: isQuoted
        ? `${model.label}，${count} ${unit}${IMAGE_TARGET_LABELS[target]}，${formatPrice(plan.cents, !isReal)}`
        : null,
      items: [
        isRevising,
        model.where,
        target,
        count,
        plan.isToWrite,
        source,
        sent,
        isRevising ? [] : without,
      ],
      isReal,
      // 用哪个图片模型不在这里选。
      isPicked: false,
      choice: JSON.stringify([
        target,
        count,
        writing,
        source !== null,
        source && selected,
        without,
      ]),
      facts: {
        ...modelFacts(latest, target, plan.each),
        ...(sent.length > 0 && {
          [`references ${target}`]: {
            name: '带上的参考图',
            value: sent.map(({ label }) => label).join('、'),
            basis: sent.map(({ mediaId }) => mediaId).join(),
          },
        }),
        [`writing ${JSON.stringify(writing)}`]: {
          name: '先整理成英文这一步',
          value: plan.isToWrite ? '要做' : '不用做',
        },
        ...(plan.isToWrite && {
          writer: { name: '整理成英文的模型', value: latest.writer?.label ?? '没有选' },
          // 描述越长越贵，所以人自己保存过的不比。
          [`writing price ${JSON.stringify(writing)}`]: {
            name: '整理成英文的价格',
            value: formatYuan(plan.writingCents),
          },
        }),
      },
    };
  };
  const main = plan(false);
  const revising = plan(true);

  async function generate(revise: ImageSubmission['revise']) {
    if (!quote) return;
    const { cents, isToWrite, writingCents } = revise ? revising : main;
    const agreed = await confirmPay({
      cents,
      what: '出图',
      notes: !isToWrite
        ? []
        : [
            writer?.cents == null
              ? '整理提示词的语言模型没有填单价，它的花费另算。'
              : `其中整理提示词约 ${formatYuan(writingCents)}，用 ${writer.label}。`,
          ],
    });
    if (!agreed) return;
    const body: Omit<ImageSubmission, 'requestId'> = {
      ...{ fingerprint: quote.fingerprint, target, revise, count: Number(count) },
      manual:
        revise || !manual
          ? null
          : {
              ...{ description: manual.description, layout: manual.layout },
              ...{ finish: manual.finish, avoid: manual.avoid },
            },
      carry: revise ? null : (carried?.jobId ?? null),
      sheet: target === 'sheet' ? sheetPick : null,
      without: revise ? [] : removed.map(({ mediaId }) => mediaId),
      ...(isReal ? {} : { scenario }),
    };
    const what = `${IMAGE_TARGET_LABELS[target]} ${count} ${unit}，${formatPrice(cents, !isReal)}`;
    isRevision.current = revise !== null;
    await images.submit(body, { what, isReal });
  }
  /** 手工写的换掉就找不回来，所以先问。 */
  async function automatic() {
    const words = isDirect ? '提示词' : '英文';
    const agreed = await confirm({
      title: `不用你改过的${words}了？`,
      body: `改过的内容会去掉，以后出图用自动${isDirect ? '拼好' : '整理'}的。已经出好的图不受影响，“怎么画的”里还能看到当时用的${words}。`,
      confirm: '改回自动的',
    });
    if (agreed) setEdited(null);
  }
  async function writeOnly() {
    if (!writer) return;
    const { fingerprint, cents } = writer;
    const price = cents === null ? '没有填单价，只记用量' : `约 ${formatYuan(cents)}`;
    // 没有真的语言模型时没有这个按钮。
    await prompts.submit({ fingerprint }, { what: `整理提示词，${price}`, isReal: true });
  }

  const shown = latest.candidates.filter((candidate) => candidate.target === target);
  const viewed: ImageCandidate | undefined =
    shown.find(({ jobId }) => jobId === selected) ?? shown[0];
  const running = jobs.filter(
    (job) => job.kind === 'image' && job.imageTarget === target && activityOf([job]) !== null,
  );
  const attention = jobs.filter(needsPerson);

  return (
    <>
      <GenerateBar
        reference={reference}
        state={latest}
        plan={main}
        offer={offer(false, main, null)}
        {...{ target, count, scenario, manual, sheet }}
        ready={ready}
        isCarrying={carried !== null}
        isPicked={sheetPick !== null}
        without={without}
        onWithout={setWithout}
        isFirst={shown.length === 0}
        running={jobs.filter((job) => job.kind === 'image' && activityOf([job]) !== null)}
        isWriting={isWriting}
        workerRunning={latest.workerRunning}
        onTarget={(value) => {
          setTarget(value);
          setSelected(null);
        }}
        onCount={setCount}
        onScenario={setScenario}
        onPick={setPicked}
        onAutomatic={() => void automatic()}
        onCarry={(isWanted) => setCarrying(isWanted ? (requested?.jobId ?? null) : null)}
        onGenerate={() => void generate(null)}
        onBudget={read}
      >
        <Problem text={images.problem || prompts.problem} />
        <LastFailure jobs={jobs} />
      </GenerateBar>
      <div className="image-rest">
        <UnconfirmedNotice unconfirmed={images.unconfirmed} busy={busy} />
        <UnconfirmedNotice unconfirmed={prompts.unconfirmed} busy={busy} />
        {stale !== '' && (
          <Notice tone="warning">
            <p>没有读到最新的情况，先不能提交，免得不知不觉再花一次。</p>
            <div className="actions">
              <Button size="small" icon={RotateCw} onClick={() => void read()}>
                重新读取
              </Button>
            </div>
          </Notice>
        )}
        {attention.length > 0 && (
          <div className="stack">
            {attention.map((job) => (
              <JobCard
                key={job.id}
                job={job}
                workerRunning={latest.workerRunning}
                showResult={false}
                onChanged={refresh}
              />
            ))}
          </div>
        )}
        <Results
          {...{ reference, url, target, count, note, read, stale, running }}
          state={latest}
          candidates={shown}
          viewed={viewed}
          onView={setSelected}
          revising={revising}
          // 写好了要求，又出来了新的一张时，照着改的就换了一张，也要停住。
          offer={offer(true, revising, note.trim() === '' ? null : (viewed?.jobId ?? null))}
          onNote={setNote}
          onRevise={(jobId) => void generate({ jobId, note: note.trim() })}
          onChanged={async () => {
            await Promise.all([onChanged(), refresh()]);
          }}
        />
        <PromptSection
          // 没有语言模型时要自己写，所以直接打开。
          key={String(isReal && !isDirect && writer === null)}
          open={isReal && !isDirect && writer === null}
          reference={reference}
          state={latest}
          auto={carried ?? draft.auto}
          isCurrent={ready !== null}
          layout={quote?.layouts[sheet.figure] ?? ''}
          finish={quote?.finish ?? ''}
          manual={manual}
          readOnly={isWriting}
          canWrite={
            !blocked &&
            !busy &&
            !isWriting &&
            !unsaved &&
            !writer?.problem &&
            latest.sourceProblem === null &&
            budget.limitCents !== null
          }
          onEdit={setEdited}
          onAutomatic={() => void automatic()}
          onWrite={() => void writeOnly()}
        />
      </div>
    </>
  );
}

/** 最近一次提交没有做成的。之后又提交过，就不再提。 */
function LastFailure({ jobs }: { jobs: readonly Job[] }) {
  const last = jobs.filter(
    ({ requestId, status }) => requestId === jobs[0]?.requestId && status === 'failed',
  );
  const prompt = last.find((job) => job.kind === 'image_prompt');
  const images = last.filter((job) => job.kind === 'image');
  if (prompt) {
    return (
      <Notice tone="error">
        <p>
          <strong>没有把描述整理成英文{images.length > 0 && '，所以没有出图'}。</strong>
          {prompt.problem}。
        </p>
        <p>
          {images.length > 0 && '出图没有花钱。'}
          {prompt.costState === 'released'
            ? '整理也没有花钱。'
            : `整理记下花费 ${formatYuan(prompt.costCents)}。`}
        </p>
      </Notice>
    );
  }
  if (images.length === 0) return null;
  // 图没有出成，但是先整理的英文已经花了钱。
  const writing = jobs.find(
    (job) =>
      job.kind === 'image_prompt' &&
      job.requestId === jobs[0]?.requestId &&
      job.status === 'succeeded',
  );
  return (
    <Notice tone="error">
      {[...new Set(images.map(({ problem }) => problem))].map((problem) => (
        <p key={problem}>{problem}。</p>
      ))}
      <p>
        {images.some(({ costState }) => costState === 'settled')
          ? '供应商没有写明这种情况收不收费，先按扣费记账，实际以账单为准。'
          : writing
            ? '出图没有扣费。'
            : '没有扣费。'}
        {writing && `先整理英文记下花费 ${formatYuan(writing.costCents)}。`}
      </p>
    </Notice>
  );
}
