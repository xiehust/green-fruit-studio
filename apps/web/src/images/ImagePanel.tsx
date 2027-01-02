import {
  activityOf,
  IMAGE_TARGET_LABELS,
  type ImageCandidate,
  type ImageGeneration,
  type ImageSubmission,
  type ImageTarget,
  isPaidModel,
  type Job,
  type ManualPrompt,
  needsPerson,
  type Reference,
  type Scenario,
  type SheetChoice,
  type SheetPick,
  TARGETS_OF,
} from '@green-fruit/shared';
import { RotateCw } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { JobCard } from '../JobCard.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { formatPrice } from '../money.ts';
import type { Offer } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { useAction } from '../useAction.ts';
import { useActivity } from '../useActivity.ts';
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
  const { jobs, model, draft, budget } = latest;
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
  usePolling(useActivity(jobs), refresh);
  const isJob = plainJobsIn(reference.work.id);
  const isPrice = changesOf('works', 'models', 'settings');
  // 在别的窗口设好了预算、换了模型、选了底图，也要看到。图位和描述变了的，上面跟着 reference 重新读。
  useKeepFresh(read, (change) => isJob(change) || isPrice(change), { loaded });

  const [target, setTarget] = useState<ImageTarget>(TARGETS_OF[reference.kind][0] ?? 'sheet');
  const [count, setCount] = useState('3');
  const [scenario, setScenario] = useState<Scenario>('success');
  const quote = latest.targets.find((one) => one.target === target);

  // undefined 表示没有动过，用服务器上最近一次用的；null 表示改回自动的。
  const [edited, setEdited] = useState<ManualPrompt | null>();
  const [note, setNote] = useState('');
  /** 去掉的参考图。 */
  const [without, setWithout] = useState<readonly string[]>([]);
  /** 正在看哪一张。没有选时看最新的。 */
  const [selected, setSelected] = useState<string | null>(null);
  const manual = edited === undefined ? draft.manual : edited;
  const picking = usePickSheet(url, read);
  const sheetPick = picking.next === undefined ? draft.picked : picking.next;
  const sheet = sheetPick ?? draft.sheet;
  useUnsaved(Boolean(edited) || note !== '');

  const confirmPay = usePayConfirm(latest, reference.work.id);
  const confirm = useConfirm();
  /** 刚提交的是照着某一张改，还是上面的按钮。没收到回答、再试的也是同一份。 */
  const isRevision = useRef(false);
  const budgetKey = JSON.stringify(budget);
  const onImages = () => {
    setSelected(null);
    if (isRevision.current) return setNote('');
    setEdited(undefined);
  };
  const images = useSubmission(`${url}/generated-images`, jobs, read, onImages, budgetKey);
  const blocked = stale !== '' || images.blocked;
  const { busy } = images;

  /** 真的画。isPaid 是会花钱的：自己部署的也是真的画，但不收钱。 */
  const isReal = !model.simulated;
  const isPaid = isPaidModel(model);
  const needsBudget = isPaid && budget.limitCents === null;
  const unit = unitOf(target);
  const references = quote?.references ?? [];
  const removed = references.filter(({ mediaId }) => without.includes(mediaId));
  /** 每张多少分。照着一张改时只带那一张。 */
  const centsOf = (revising: boolean) =>
    revising
      ? (quote?.reviseCents ?? 0)
      : (quote?.cents ?? 0) - (quote?.referenceCents ?? 0) * removed.length;
  // 正在提交时按钮本来就停用，这时的价格不算人看过的。
  const isQuoted = quotedSaves === saves && !busy && picking.next === undefined;
  /** 这样出图要花多少，为什么现在不能。 */
  function plan(revising: boolean): Plan {
    // 去掉参考图是人自己改的，不算单价变了。
    const each = (revising ? quote?.reviseCents : quote?.cents) ?? 0;
    const cents = centsOf(revising) * Number(count);
    const isUnsaved = manual === null && unsaved && !revising;
    const obstacle =
      latest.sourceProblem ??
      // 写了还没保存时，服务器看到的仍是空的，会说“先写描述”，所以先说这个。
      (isUnsaved ? '描述有没保存的修改，请先在右边保存' : null) ??
      quote?.problem ??
      null;
    return {
      ...{ each, cents, obstacle },
      disabled: obstacle !== null || blocked || busy || !isQuoted || needsBudget,
    };
  }
  /** 不是人在这里改出来的价格，付费按钮先停住。source 是照着哪一张改，没有时为 null。 */
  const offer = (isRevising: boolean, plan: Plan, source: string | null): Offer => {
    // 照着一张改时不带别的参考图。
    const sent = isRevising ? [] : references;
    return {
      text: isQuoted
        ? `${model.label}，${count} ${unit}${IMAGE_TARGET_LABELS[target]}，${formatPrice(plan.cents, !isReal, model.free)}`
        : null,
      items: [isRevising, model.where, target, count, source, sent, isRevising ? [] : without],
      isReal: isPaid,
      // 用哪个图片模型不在这里选。
      isPicked: false,
      choice: JSON.stringify([target, count, source !== null, source && selected, without]),
      facts: {
        ...modelFacts(latest, target, plan.each),
        ...(sent.length > 0 && {
          [`references ${target}`]: {
            name: '带上的参考图',
            value: sent.map(({ label }) => label).join('、'),
            basis: sent.map(({ mediaId }) => mediaId).join(),
          },
        }),
      },
    };
  };
  const main = plan(false);
  const revising = plan(true);

  async function generate(revise: ImageSubmission['revise']) {
    if (!quote) return;
    const { cents } = revise ? revising : main;
    const agreed = await confirmPay({
      cents,
      what: '出图',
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
      without: revise ? [] : removed.map(({ mediaId }) => mediaId),
      ...(isReal ? {} : { scenario }),
    };
    const what = `${IMAGE_TARGET_LABELS[target]} ${count} ${unit}，${formatPrice(cents, !isReal, model.free)}`;
    isRevision.current = revise !== null;
    await images.submit(body, { what, isReal: isPaid });
  }
  /** 手工写的换掉就找不回来，所以先问。 */
  async function automatic() {
    const agreed = await confirm({
      title: '不用你改过的提示词了？',
      body: '改过的内容会去掉，以后出图照描述拼。已经出好的图不受影响，“怎么画的”里还能看到当时用的提示词。',
      confirm: '改回自动的',
    });
    if (agreed) setEdited(null);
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
        isPicked={sheetPick !== null}
        without={without}
        onWithout={setWithout}
        isFirst={shown.length === 0}
        running={jobs.filter((job) => job.kind === 'image' && activityOf([job]) !== null)}
        workerRunning={latest.workerRunning}
        onTarget={(value) => {
          setTarget(value);
          setSelected(null);
        }}
        onCount={setCount}
        onScenario={setScenario}
        onPick={picking.pick}
        onAutomatic={() => void automatic()}
        onGenerate={() => void generate(null)}
        onBudget={read}
      >
        <Problem text={picking.problem || images.problem} />
        <LastFailure jobs={jobs} />
      </GenerateBar>
      <div className="image-rest">
        <UnconfirmedNotice unconfirmed={images.unconfirmed} busy={busy} />
        {stale !== '' && (
          <Notice tone="warning">
            <p>没有读到最新的情况，先不能提交，免得不知不觉再花一次。</p>
            <div className="actions">
              <Button unlocked size="small" icon={RotateCw} onClick={() => void read()}>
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
          {...{ reference, draft, manual }}
          layout={quote?.layouts[sheet.figure] ?? ''}
          finish={quote?.finish ?? ''}
          onEdit={setEdited}
          onAutomatic={() => void automatic()}
        />
      </div>
    </>
  );
}

/**
 * 选底图马上存下来，agent 出图也用它。存好、重新读过报价之前，next 是正要换成的那张，这时不能出图。连着换几次的，
 * 一次一次按先后存。
 */
function usePickSheet(url: string, read: () => Promise<boolean>) {
  const [next, setNext] = useState<SheetChoice | null>();
  const { run, problem } = useAction();
  const queue = useRef(Promise.resolve());
  const waiting = useRef(0);
  const pick = (sheet: SheetChoice | null) => {
    setNext(sheet);
    waiting.current += 1;
    queue.current = queue.current.then(async () => {
      const body: SheetPick = { sheet };
      await run('换底图', () => api('POST', `${url}/sheet`, { body }));
      waiting.current -= 1;
      if (waiting.current > 0) return;
      // 没有存上的，也照服务器上的显示。
      await read();
      if (waiting.current === 0) setNext(undefined);
    });
  };
  return { next, pick, problem };
}

/** 最近一次提交没有做成的。之后又提交过，就不再提。 */
function LastFailure({ jobs }: { jobs: readonly Job[] }) {
  const images = jobs.filter(
    ({ kind, requestId, status }) =>
      kind === 'image' && requestId === jobs[0]?.requestId && status === 'failed',
  );
  if (images.length === 0) return null;
  return (
    <Notice tone="error">
      {[...new Set(images.map(({ problem }) => problem))].map((problem) => (
        <p key={problem}>{problem}。</p>
      ))}
      <p>
        {images.some(({ costState }) => costState === 'settled')
          ? '供应商没有写明这种情况收不收费，先按扣费记账，实际以账单为准。'
          : !images.every(({ free }) => free) && '没有扣费。'}
      </p>
    </Notice>
  );
}
