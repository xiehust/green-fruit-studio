import {
  ACTIVE_STATUSES,
  type Change,
  type RecordsPlace,
  type Rescript,
  type RescriptChange,
  type RescriptDecision,
  type RescriptRow,
  type Unaffected,
  type WorkScripts,
} from '@green-fruit/shared';
import { ArrowRight, CircleAlert, CircleCheck, ListChecks } from 'lucide-react';
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { comparePath } from '../links.ts';
import { RecordsLink } from '../RecordsLink.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page, useTitle } from '../shell/Page.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { scrollByPage } from '../ui/movement.ts';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { discardUnsaved, useUnsaved } from '../unsaved.tsx';
import { changesInEpisode, plainJobsIn, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { usePolling } from '../usePolling.ts';
import { useSubmission } from '../useSubmission.ts';
import { ChangeCard } from './ChangeCard.tsx';
import { type Decisions, useDecisions } from './decisions.ts';
import { PreviewDialog } from './PreviewDialog.tsx';
import { SplitDialog } from './SplitDialog.tsx';
import { nameShots, REASONS, scriptName } from './words.ts';

const isContent = (change: Change, workId: string, episodeId: string) =>
  changesInEpisode(workId, episodeId, 'episodes', 'shots', 'settings', 'scripts')(change);

/** 新旧剧本逐处对照：左边旧的，中间受影响的镜头，右边新的。确认之前什么都不改。 */
export function Compare({
  loaded,
  url,
  scripts,
}: {
  loaded: Rescript;
  url: string;
  scripts: WorkScripts;
}) {
  const { latest: rescript, read, refresh, problem: stale } = useLatest(loaded, url);
  const { plan, episode, work, next, old, split } = rescript;
  useTitle(`换剧本 · ${episode.label}`);
  const navigate = useNavigate();
  const decisions = useDecisions(rescript);
  const { open, plain, isDirty } = decisions;
  /** 已经换成这一份了：没收到回答的那次其实成了，或者别处换好了。决定不用再留着。 */
  const isDone = old.id === next.id;
  useUnsaved(isDirty && !isDone);
  const isSplitting = split.job !== null && ACTIVE_STATUSES.includes(split.job.status);
  usePolling(isSplitting ? 'busy' : null, refresh);
  // 逐处比较要算一会儿，隔得久一点。任务只看有没有拆好，镜头的配音和视频不用管。
  useKeepFresh(
    read,
    (change) =>
      isContent(change, work.id, episode.id) || (isSplitting && plainJobsIn(work.id)(change)),
    { loaded, every: 3000 },
  );

  const [problem, setRefusal] = useState<{ text: string; place: RecordsPlace | null } | null>(null);
  const setProblem = useCallback(
    (text: string, place: RecordsPlace | null = null) => setRefusal(text ? { text, place } : null),
    [],
  );
  const [splitting, setSplitting] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<RescriptDecision[] | null>(null);
  const submission = useSubmission(
    `/api/script-episodes/${next.id}/partial-split`,
    split.job ? [split.job] : [],
    read,
  );
  const page = useRef<HTMLDivElement>(null);
  const show = useCallback((key: string) => {
    const card = [...(page.current?.querySelectorAll<HTMLElement>('[data-change]') ?? [])].find(
      (one) => one.dataset.change === key,
    );
    scrollByPage(card, { block: 'center' });
    card?.focus({ preventScroll: true });
  }, []);
  const closeSplit = useCallback(() => setSplitting(null), []);

  function review() {
    const result = decisions.collect();
    if ('decisions' in result) {
      setProblem('');
      setConfirming(result.decisions);
      return;
    }
    setProblem(result.why);
    show(result.change.key);
  }
  async function done() {
    // 已经改好了，决定不用再留着。
    discardUnsaved();
    await navigate(comparePath(work.id, episode.id), { replace: true });
  }
  const total = plan.changes.length;
  const [first] = open;
  // 正在看会改什么的时候，别处又改过、有要重新决定的，就先回来。
  const mustReturn = confirming !== null && (first !== undefined || decisions.stale > 0);
  useEffect(() => {
    if (!mustReturn) return;
    setConfirming(null);
    setProblem('这一集刚在别处变过，一处都没有改。变过的几处请重新决定，写过的还留着');
  }, [mustReturn, setProblem]);
  if (isDone) return <Replaced rescript={rescript} />;

  return (
    <div className="rescript" ref={page}>
      <div className="page-scroll" tabIndex={-1}>
        <header className="rescript-header">
          <div>
            <h1>换剧本 · {episode.label}</h1>
            <p className="muted">
              {total === 0
                ? '和现在的剧本对照，没有要决定的地方。'
                : `${total} 处要决定。确认之前不会动任何镜头，也不花钱。`}
            </p>
          </div>
          <div className="actions">
            {plain.length > 0 && (
              <Button icon={ListChecks} onClick={() => decisions.chooseAll(plain, 'follow')}>
                只改了字的都照新的改（{plain.length}）
              </Button>
            )}
            {open.length > 0 && (
              <Button variant="quiet" onClick={() => decisions.chooseAll(open, 'keep')}>
                其余的都保持原样（{open.length}）
              </Button>
            )}
          </div>
        </header>
        <RefreshProblem problem={stale} refresh={refresh} />
        {decisions.stale > 0 && (
          <Notice tone="warning" role="alert">
            <p>你决定过的 {decisions.stale} 处刚在别处变过，请重新看。写过的内容还留着。</p>
            <div className="actions">
              <Button size="small" onClick={decisions.dropStale}>
                知道了
              </Button>
            </div>
          </Notice>
        )}
        {split.job?.status === 'failed' && (
          <Notice tone="warning">
            <p>模型没有拆成新加的几段：{split.job.problem}。可以再试一次，或者自己写。</p>
          </Notice>
        )}
        <div className="rescript-columns">
          <div className="rescript-column-heads">
            <div>
              <h2>现在的</h2>
              <span className="muted">{scriptName(old)}</span>
            </div>
            <div>
              <h2>要决定的</h2>
              <span className="muted">{total === 0 ? '没有' : `还剩 ${open.length} 处`}</span>
            </div>
            <div>
              <h2>新的</h2>
              <ScriptPicker rescript={rescript} scripts={scripts} />
            </div>
          </div>
          <Rows rescript={rescript} decisions={decisions} onSplit={setSplitting} />
        </div>
      </div>
      <section className="action-bar script-confirm" aria-label="确认换剧本">
        <span className={classes('script-confirm-icon', first && 'blocked')} aria-hidden="true">
          {first ? <CircleAlert size={20} /> : <CircleCheck size={20} />}
        </span>
        <div className="script-confirm-text">
          <h2>{first ? `还有 ${open.length} 处没有决定` : '都决定好了'}</h2>
          {problem ? (
            <div role="alert" className="script-confirm-problem">
              <p>{problem.text}</p>
              <RecordsLink place={problem.place} newTab />
            </div>
          ) : (
            <p>
              {first
                ? '每一处都决定之后才能确认'
                : '下一步先看清楚会改哪些、几个结果会过期，再确认'}
            </p>
          )}
        </div>
        {first ? (
          <Button unlocked size="large" onClick={() => show(first.key)}>
            去看下一处
          </Button>
        ) : (
          <Button
            size="large"
            variant="primary"
            icon={ArrowRight}
            className="icon-end"
            onClick={review}
          >
            看看会改什么
          </Button>
        )}
      </section>
      <SplitDialog
        rescript={rescript}
        first={splitting}
        submission={submission}
        onClose={closeSplit}
      />
      <PreviewDialog
        rescript={rescript}
        decisions={confirming}
        onClose={(isUncertain) => {
          setConfirming(null);
          // 没收到回答的那次可能已经改好了。
          if (isUncertain) void refresh();
        }}
        onShow={(key) => {
          setConfirming(null);
          // 等窗口关上，焦点才能放到那一处。
          setTimeout(() => show(key));
        }}
        onStale={read}
        onChanged={(reason, place) => {
          setConfirming(null);
          setProblem(reason, place);
          void refresh();
        }}
        onDone={() => void done()}
      />
    </div>
  );
}

/** 打开对照之后，这一集已经换成了这份剧本。 */
function Replaced({ rescript: { work, episode, next } }: { rescript: Rescript }) {
  return (
    <Page title={`换剧本 · ${episode.label}`}>
      <Notice tone="success" role="status">
        <p>
          这一集已经换成“{scriptName(next)}
          ”了，是你刚才确认的，或者别处换的。不用再确认，改了什么在记录里，也能撤销。
        </p>
        <div className="actions">
          <ButtonLink size="small" to={comparePath(work.id, episode.id)}>
            看改了什么
          </ButtonLink>
        </div>
      </Notice>
    </Page>
  );
}

/** 换一份，或者换成那一份里的另一集来对照。 */
function ScriptPicker({ rescript, scripts }: { rescript: Rescript; scripts: WorkScripts }) {
  const navigate = useNavigate();
  const { old, next, work, episode } = rescript;
  const options = scripts.scripts.flatMap((script) =>
    script.episodes
      .filter((one) => one.id !== old.id)
      .map((one) => ({
        value: one.id,
        label: `${script.name || '粘贴的剧本'} · 第 ${one.order} 集${one.title && ` ${one.title}`} · ${new Date(script.createdAt).toLocaleString('zh-CN')}`,
      })),
  );
  if (options.length < 2) return <span className="muted">{scriptName(next)}</span>;
  return (
    <Select
      unlocked
      label="和哪一份对照"
      hideLabel
      value={next.id}
      options={options}
      onChange={(id) => void navigate(comparePath(work.id, episode.id, id))}
    />
  );
}

/** 一样的段落连着这么多时收起来。 */
const FOLD_FROM = 4;

type Item =
  | { kind: 'rows'; rows: RescriptRow[]; changes: RescriptChange[]; notes: Unaffected[] }
  | { kind: 'fold'; rows: RescriptRow[] };

/** 把每一处放到它那一行上。一行一段，新旧左右对着；同一处的几段放在一行里；一样的收起来。 */
function toItems({ plan }: Rescript): { head: RescriptChange[]; items: Item[] } {
  const rowOf = ({ old, next }: { old: number[]; next: number[] }) =>
    plan.rows.findIndex(
      (row) =>
        (row.next !== null && row.next === next[0]) ||
        (next.length === 0 && row.old !== null && row.old === old[0]),
    );
  // 因为标题换了场的，放在那个标题旁边，才看得出为什么。
  const placeOf = (change: RescriptChange) =>
    change.kind === 'moved' && change.cause === 'heading'
      ? plan.rows.findIndex((row) => row.old !== null && change.old.includes(row.old))
      : rowOf(change);
  const placed = Map.groupBy(plan.changes, placeOf);
  const notes = Map.groupBy(plan.unaffected, ({ old, next }) =>
    rowOf({ old: old === null ? [] : [old], next: next === null ? [] : [next] }),
  );
  const items: Item[] = [];
  for (const [index, row] of plan.rows.entries()) {
    const own = { changes: placed.get(index) ?? [], notes: notes.get(index) ?? [] };
    const isPlain = row.kind === 'same' && !row.moved && own.changes.length === 0;
    const last = items.at(-1);
    const isSameChange =
      last?.kind === 'rows' &&
      own.changes.length === 0 &&
      last.changes.some(({ old, next }) =>
        row.next === null ? row.old !== null && old.includes(row.old) : next.includes(row.next),
      );
    if (isSameChange) last.rows.push(row);
    else if (!isPlain) items.push({ kind: 'rows', rows: [row], ...own });
    else if (last?.kind === 'fold') last.rows.push(row);
    else items.push({ kind: 'fold', rows: [row] });
  }
  return { head: placed.get(-1) ?? [], items };
}

function Rows({
  rescript,
  decisions,
  onSplit,
}: {
  rescript: Rescript;
  decisions: Decisions;
  onSplit: (key: string) => void;
}) {
  const { head, items } = useMemo(() => toItems(rescript), [rescript]);
  const shotsAt = useMemo(() => shotsByParagraph(rescript), [rescript]);
  const { choose, write, writeAction } = decisions;
  const cardsOf = (changes: readonly RescriptChange[]) =>
    changes.map((change) => (
      <ChangeCard
        key={change.key}
        change={change}
        rescript={rescript}
        choice={decisions.choiceOf(change)}
        isStale={decisions.isStale(change)}
        draft={decisions.own[change.key]}
        actionText={'shotId' in change ? decisions.actions[change.shotId] : undefined}
        combined={change.kind === 'action' ? decisions.combinedOf(change.shotId) : undefined}
        onChoose={choose}
        onWrite={write}
        onWriteAction={writeAction}
        onSplit={onSplit}
      />
    ));
  return (
    <div className="rescript-rows">
      {head.length > 0 && (
        <div className="rescript-row">
          <div />
          <div className="rescript-cards">{cardsOf(head)}</div>
          <div />
        </div>
      )}
      {items.map((item) =>
        item.kind === 'fold' ? (
          <Same
            key={`same-${item.rows[0]?.next}`}
            rows={item.rows}
            rescript={rescript}
            shotsAt={shotsAt}
          />
        ) : (
          <div key={`${item.rows[0]?.old}-${item.rows[0]?.next}`} className="rescript-row">
            <Side side="old" rows={item.rows} text={rescript.old.paragraphs} />
            <div className="rescript-cards">
              {cardsOf(item.changes)}
              {item.changes.length === 0 && item.notes[0] && (
                <p className="rescript-reason">不用决定：{REASONS[item.notes[0].reason]}</p>
              )}
            </div>
            <Side side="next" rows={item.rows} text={rescript.next.paragraphs} />
          </div>
        ),
      )}
    </div>
  );
}

/** 旧剧本的每一段对应哪几个镜头。 */
function shotsByParagraph({ shots }: Rescript): ReadonlyMap<number, string> {
  const pairs = shots.flatMap((shot) => shot.paragraphs.map((at) => ({ at, shot })));
  return new Map(
    [...Map.groupBy(pairs, ({ at }) => at)].map(([at, own]) => [
      at,
      nameShots(own.map(({ shot }) => shot)),
    ]),
  );
}

/** 没有变的几段。连着很多时先收起来。 */
const Same = memo(function Same({
  rows,
  rescript,
  shotsAt,
}: {
  rows: readonly RescriptRow[];
  rescript: Rescript;
  shotsAt: ReadonlyMap<number, string>;
}) {
  const [isOpen, setOpen] = useState(rows.length < FOLD_FROM);
  if (!isOpen) {
    return (
      <div className="rescript-fold">
        <Button unlocked size="small" variant="quiet" onClick={() => setOpen(true)}>
          {rows.length} 段没有变，展开看
        </Button>
      </div>
    );
  }
  return rows.map((row) => (
    <div key={row.next} className="rescript-row same">
      <Paragraph side="old" row={row} text={rescript.old.paragraphs} />
      <p className="rescript-reason">{shotsAt.get(row.old ?? 0) ?? ''}</p>
      <Paragraph side="next" row={row} text={rescript.next.paragraphs} />
    </div>
  ));
});

/** 一边的几段。这一边一段都没有时只说一次。 */
function Side({
  side,
  rows,
  text,
}: {
  side: 'old' | 'next';
  rows: readonly RescriptRow[];
  text: readonly string[];
}) {
  const own = rows.filter((row) => row[side] !== null);
  return (
    <div className="rescript-side">
      {(own.length > 0 ? own : rows.slice(0, 1)).map((row) => (
        <Paragraph key={row[side]} side={side} row={row} text={text} />
      ))}
    </div>
  );
}

function Paragraph({
  side,
  row,
  text,
}: {
  side: 'old' | 'next';
  row: RescriptRow;
  text: readonly string[];
}) {
  const number = row[side];
  if (number === null) {
    return (
      <p className="rescript-text missing">
        {side === 'old' ? '原来没有这一段' : '新剧本里没有这一段'}
      </p>
    );
  }
  const content: ReactNode = row.pieces
    ? row.pieces.map(({ kind, text: words }, index) => {
        if (kind === 'same') return words;
        if ((kind === 'removed') !== (side === 'old')) return null;
        // biome-ignore lint/suspicious/noArrayIndexKey: 差异算好之后不会变
        if (kind === 'removed') return <del key={index}>{words}</del>;
        // biome-ignore lint/suspicious/noArrayIndexKey: 差异算好之后不会变
        return <ins key={index}>{words}</ins>;
      })
    : text[number - 1];
  return (
    <p className={classes('rescript-text', row.kind !== 'same' && side)}>
      <span className="rescript-number">
        <span className="visually-hidden">第 </span>
        {number}
        <span className="visually-hidden"> 段：</span>
      </span>
      <span>
        {content}
        {row.moved && <Badge>{side === 'old' ? '挪走了' : '挪到这里'}</Badge>}
      </span>
    </p>
  );
}
