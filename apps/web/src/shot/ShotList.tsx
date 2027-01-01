import {
  episodeLabel,
  type Scene,
  SHOT_SIZE_LABELS,
  SHOT_STAGE_LABELS,
  type Shot,
  sceneLabel,
  seconds,
} from '@green-fruit/shared';
import {
  ArrowDown,
  ArrowUp,
  Combine,
  Ellipsis,
  FileUp,
  Link2,
  ListChecks,
  ListFilter,
  MapPin,
  PencilLine,
  Plus,
  Sparkles,
  Trash2,
  Volume2,
} from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { BudgetMissing } from '../BudgetSummary.tsx';
import { BatchDialog, type BatchDialogProps } from '../batch/BatchDialog.tsx';
import { shotsLabel } from '../batch/words.ts';
import { planMove } from '../canvas/moving.ts';
import { attentionPath, canvasPath, comparePath, episodeShotsPath, IMPORTING } from '../links.ts';
import { VideoThumb } from '../MediaPlayer.tsx';
import { describeBoth, describeBriefly, describeShots } from '../money.ts';
import { Problem } from '../Problems.tsx';
import { usePlayingShot } from '../preview/usePreviewPlayer.ts';
import { RecordsLink } from '../RecordsLink.tsx';
import { RegroupDialog } from '../segment/RegroupDialog.tsx';
import { mergeInput } from '../segment/regroup.ts';
import { NotLoaded } from '../shell/NotLoaded.tsx';
import { usePlace } from '../shell/place.tsx';
import { StageEntry } from '../stage/StageEntry.tsx';
import { lookOfShot } from '../stages.ts';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { Menu, MenuItem, MenuLink } from '../ui/Menu.tsx';
import { scrollByPage } from '../ui/movement.ts';
import { notify } from '../ui/Toast.tsx';
import { discardUnsaved, useConfirmLeave } from '../unsaved.tsx';
import { ignoreNotFound, useAction } from '../useAction.ts';
import { useCreate } from '../useCreate.ts';
import { isTodo, type ListedShot, useEpisodeShots } from './EpisodeShots.tsx';
import { OnlyCandidates } from './OnlyCandidates.tsx';
import { EpisodeDialog, NewSceneDialog, SceneDialog } from './SceneDialogs.tsx';

/** 停下来这么久才打开，按住方向键时不会把路过的每一个都读一遍。 */
const OPEN_AFTER_MS = 140;

/** 正在打开的对话框。 */
type Dialog = { kind: 'episode' } | { kind: 'new_scene' } | { kind: 'scene'; scene: Scene } | null;
type Batch = Pick<BatchDialogProps, 'title' | 'scope'>;

/**
 * 分镜页左边：这一集的全部镜头，按场分开。上下键换镜头；新建、挪动、删除镜头和场，改场的地点，
 * 选几个一起生成，都在这里。
 */
export function ShotList() {
  const { episodeId, episode, progress, shots, failed, retry, onRegrouped } = useEpisodeShots();
  const { pathname } = useLocation();
  const currentId = /^\/shots\/([^/]+)/.exec(pathname)?.[1] ?? null;
  /** 在舞台页时，正在摆的是哪一场。 */
  const stageId = /^\/scenes\/([^/]+)\/stage/.exec(pathname)?.[1] ?? null;
  const [onlyTodo, setOnlyTodo] = useState(false);
  /** 选了哪几个镜头。null 表示不在多选。 */
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [isBatchOpen, setBatchOpen] = useState(false);
  /** 要合成一段的，按先后。 */
  const [merge, setMerge] = useState<ListedShot[] | null>(null);
  const confirmLeave = useConfirmLeave();
  const { run, busy, problem, place } = useAction();
  const { workId, script } = usePlace();
  /** 合成之后，正在看的镜头要重新读取，所以写到一半的先问。 */
  const askMerge = async (next: ListedShot[]) => {
    if (await confirmLeave()) setMerge(next);
  };
  const openBatch = (next: Batch) => {
    setBatch(next);
    setBatchOpen(true);
  };

  const todos = shots.filter(isTodo).length;
  // 正在看的一直留着：选用之后它就不用处理了，不能从眼前消失。
  const shown = onlyTodo ? shots.filter((shot) => isTodo(shot) || shot.id === currentId) : shots;
  const toggle = (shot: ListedShot) =>
    setChosen((now) => {
      const next = new Set(now);
      // 合成一段的一起生成，所以一起选。
      const same = shots.filter((one) => one.segmentId === shot.segmentId);
      const isOn = next.has(shot.id);
      for (const one of same) isOn ? next.delete(one.id) : next.add(one.id);
      return next;
    });
  const keys = useListKeys({ shown, currentId, onToggle: chosen ? toggle : null });

  const title = episode ? `${shots.length} 个镜头` : '镜头';
  return (
    <nav
      className={classes('side shot-list', stageId !== null && 'on-stage')}
      aria-label="这一集的镜头"
    >
      <header className="side-header">
        {episodeId ? (
          <Link to={canvasPath(episodeId)} className="shot-list-title">
            {title}
          </Link>
        ) : (
          <span className="shot-list-title">{title}</span>
        )}
        <Button
          unlocked
          size="small"
          icon={ListFilter}
          aria-pressed={onlyTodo}
          className="toggle"
          title={todos > 0 ? `有 ${todos} 个要处理` : '现在没有要处理的'}
          disabled={!onlyTodo && todos === 0}
          onClick={() => setOnlyTodo(!onlyTodo)}
        >
          只看待处理
        </Button>
        <IconButton
          icon={ListChecks}
          size="small"
          label={chosen ? '不选了' : '选几个镜头一起生成'}
          aria-pressed={chosen !== null}
          className="toggle"
          disabled={shots.length === 0}
          onClick={() => setChosen(chosen ? null : new Set())}
        />
        <Menu
          align="end"
          trigger={<IconButton icon={Ellipsis} size="small" label="这一集的更多操作" />}
        >
          <MenuItem icon={PencilLine} onSelect={() => setDialog({ kind: 'episode' })}>
            改这一集的标题…
          </MenuItem>
          {workId && episodeId && script?.episodeId === episodeId && (
            <MenuLink icon={FileUp} to={comparePath(workId, episodeId)} state={IMPORTING}>
              换剧本
            </MenuLink>
          )}
        </Menu>
      </header>
      {failed && <NotLoaded what={episode ? '最新的列表' : '列表'} onRetry={retry} />}
      {problem && (
        <div className="shot-list-problem">
          <Problem text={problem}>
            <RecordsLink place={place} />
          </Problem>
        </div>
      )}
      {episode && progress?.budgetLimitCents === null && (
        <div className="shot-list-problem">
          <BudgetMissing workId={episode.work.id} />
        </div>
      )}
      <OnlyCandidates />
      <div {...keys} className="shot-list-body">
        {episode?.scenes.map((scene, index) => {
          const own = shown.filter((shot) => shot.scene.id === scene.id);
          if (onlyTodo && own.length === 0 && scene.id !== stageId) return null;
          return (
            <SceneGroup
              key={scene.id}
              scene={scene}
              index={index}
              sceneIds={episode.scenes.map(({ id }) => id)}
              shots={own}
              currentId={currentId}
              isOnStage={scene.id === stageId}
              chosen={chosen}
              busy={busy}
              run={run}
              onToggle={toggle}
              onEdit={() => setDialog({ kind: 'scene', scene })}
              onBatch={openBatch}
            />
          );
        })}
        {episode?.scenes.length === 0 && <p className="side-empty">还没有场。</p>}
        {onlyTodo && todos === 0 && <p className="side-empty">现在没有要你处理的。</p>}
      </div>
      {episode && progress && !onlyTodo && (
        <p className="shot-list-end muted">
          {describeShots(progress.spending)}。不含出图、拆剧本和已经删除的镜头。
          <Link to={`/works/${episode.work.id}/jobs`}>看生成记录</Link>
        </p>
      )}
      {/* 镜头很多时也不用拉到最下面。 */}
      {episode && !chosen && (
        <div className="shot-list-actions">
          <Button size="small" icon={Plus} onClick={() => setDialog({ kind: 'new_scene' })}>
            新建一场
          </Button>
          {shots.length > 0 && (
            <Button
              size="small"
              icon={Sparkles}
              onClick={() =>
                openBatch({ title: '补齐整集', scope: { kind: 'episode', id: episode.id } })
              }
            >
              补齐整集
            </Button>
          )}
        </div>
      )}
      {chosen && (
        <ChosenBar
          shots={shots.filter((shot) => chosen.has(shot.id))}
          onMerge={(next) => void askMerge(next)}
          onAll={() => setChosen(new Set(shown.map((shot) => shot.id)))}
          onBatch={openBatch}
          onClose={() => setChosen(null)}
        />
      )}

      {/* 一直放在页面里：没收到回答时关掉再打开，仍然记得上次那一份。换了范围才是新的一份。 */}
      {batch && (
        <BatchDialog
          key={JSON.stringify(batch.scope)}
          {...batch}
          open={isBatchOpen}
          onClose={() => setBatchOpen(false)}
          // 有写操作时，列表和进度自己会更新。
          onChanged={ignore}
        />
      )}
      {merge && (
        <RegroupDialog
          open
          title={`${shotsLabel(merge)} 合成一段`}
          input={mergeInput(segmentsOf(merge))}
          onClose={() => setMerge(null)}
          onDone={() => {
            setChosen(null);
            onRegrouped();
          }}
        />
      )}
      {episode && (
        <>
          <EpisodeDialog
            open={dialog?.kind === 'episode'}
            episode={episode}
            label={episodeLabel(episode.order, episode.title)}
            onClose={() => setDialog(null)}
          />
          <NewSceneDialog
            open={dialog?.kind === 'new_scene'}
            episode={episode}
            onClose={() => setDialog(null)}
          />
          <SceneDialog
            scene={dialog?.kind === 'scene' ? dialog.scene : null}
            workId={episode.work.id}
            onClose={() => setDialog(null)}
          />
        </>
      )}
    </nav>
  );
}
const ignore = () => {};

const segmentsOf = (shots: readonly ListedShot[]) =>
  [...Map.groupBy(shots, (shot) => shot.segmentId)].map(([id, own]) => ({ id, shots: own }));

/** 选中的能不能合成一段：同一场里挨着的，而且还不是一段。 */
function canMerge(chosen: readonly ListedShot[], all: readonly ListedShot[]): boolean {
  const [first] = chosen;
  if (!first || segmentsOf(chosen).length < 2) return false;
  const start = all.indexOf(first);
  return chosen.every(
    (shot, index) => shot.scene.id === first.scene.id && all[start + index] === shot,
  );
}

function ChosenBar({
  shots,
  onMerge,
  onAll,
  onBatch,
  onClose,
}: {
  shots: ListedShot[];
  onMerge: (shots: ListedShot[]) => void;
  onAll: () => void;
  onBatch: (batch: Batch) => void;
  onClose: () => void;
}) {
  const { shots: all } = useEpisodeShots();
  const ids = segmentsOf(shots).map(({ id }) => id);
  return (
    <section className="chosen-bar" aria-label="选中的镜头">
      <p role="status">{shots.length === 0 ? '点镜头来选' : `选了 ${shots.length} 个镜头`}</p>
      <div className="actions">
        <Button
          size="small"
          variant="primary"
          icon={Sparkles}
          disabled={ids.length === 0}
          onClick={() =>
            onBatch({
              title: `给选中的 ${shots.length} 个镜头生成`,
              scope: { kind: 'segments', ids },
            })
          }
        >
          一起生成…
        </Button>
        {canMerge(shots, all) && (
          <Button size="small" icon={Combine} onClick={() => onMerge(shots)}>
            合成一段…
          </Button>
        )}
        <Button size="small" onClick={onAll}>
          全选
        </Button>
        <Button size="small" variant="quiet" onClick={onClose}>
          不选了
        </Button>
      </div>
    </section>
  );
}

type Run = ReturnType<typeof useAction>['run'];

function SceneGroup({
  scene,
  index,
  sceneIds,
  shots,
  currentId,
  isOnStage,
  chosen,
  busy,
  run,
  onToggle,
  onEdit,
  onBatch,
}: {
  scene: Scene;
  index: number;
  sceneIds: string[];
  /** 现在显示的，可能只有要处理的。 */
  shots: ListedShot[];
  currentId: string | null;
  /** 舞台页正在摆这一场。 */
  isOnStage: boolean;
  chosen: ReadonlySet<string> | null;
  busy: boolean;
  run: Run;
  onToggle: (shot: ListedShot) => void;
  onEdit: () => void;
  onBatch: (batch: Batch) => void;
}) {
  const label = sceneLabel(index + 1, scene.location.name, scene.time);
  const name = `第 ${index + 1} 场`;
  const actions = useMoves(`/api/scenes/${scene.id}`, index, sceneIds, run);
  const confirm = useConfirm();
  const group = useRef<HTMLElement>(null);
  const isReady = scene.shots.length === 0 || shots[0]?.progress !== undefined;
  // 舞台页换了场，列表跟着走。进度到了之后列表会变高，再移一次。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 见上
  useEffect(() => {
    if (isOnStage) {
      scrollByPage(group.current?.querySelector('.side-heading'), { block: 'nearest' });
    }
  }, [isOnStage, isReady]);
  const total = scene.shots.reduce((sum, shot) => sum + shot.durationMs, 0);
  async function remove() {
    const confirmed = await confirm({
      title: `删除${name}？`,
      body: '里面还有镜头时不能删除。',
      confirm: '删除',
      danger: true,
    });
    if (confirmed)
      await run('删除', () => api('DELETE', `/api/scenes/${scene.id}`).catch(ignoreNotFound));
  }
  return (
    <section
      ref={group}
      className={classes('side-group', isOnStage && 'current')}
      aria-label={label}
    >
      <div className="side-heading">
        <h2 className="cut" title={label}>
          {label}
        </h2>
        <span className="muted">{seconds(total)} 秒</span>
        <NewShot scene={scene} name={name} />
        <Menu
          align="end"
          trigger={<IconButton icon={Ellipsis} size="small" label={`${name}的更多操作`} />}
        >
          {scene.shots.length > 0 && (
            <MenuItem
              icon={Sparkles}
              onSelect={() =>
                onBatch({ title: `补齐${name}`, scope: { kind: 'scene', id: scene.id } })
              }
            >
              补齐这一场…
            </MenuItem>
          )}
          <MenuItem icon={MapPin} onSelect={onEdit}>
            改地点和时间…
          </MenuItem>
          {actions.up && (
            <MenuItem icon={ArrowUp} onSelect={actions.up}>
              上移{name}
            </MenuItem>
          )}
          {actions.down && (
            <MenuItem icon={ArrowDown} onSelect={actions.down}>
              下移{name}
            </MenuItem>
          )}
          <MenuItem icon={Trash2} danger onSelect={() => void remove()}>
            删除{name}
          </MenuItem>
        </Menu>
      </div>
      {scene.shots.length > 0 && <StageEntry sceneId={scene.id} name={name} />}
      {scene.shots.length === 0 && <p className="side-empty">还没有镜头，点上面的 + 新建。</p>}
      {shots.map((shot, at) => (
        <Item
          key={shot.id}
          shot={shot}
          isCurrent={shot.id === currentId}
          // 没有打开任何一个时，按 Tab 先到第一个。
          isStop={shot.id === currentId || (currentId === null && index === 0 && at === 0)}
          isJoined={shots[at - 1]?.segmentId === shot.segmentId}
          isShared={scene.shots.filter((one) => one.segmentId === shot.segmentId).length > 1}
          chosen={chosen?.has(shot.id) ?? null}
          busy={busy}
          run={run}
          onToggle={onToggle}
        />
      ))}
    </section>
  );
}

/** 上移和下移。已经在头上或末尾时没有。 */
function useMoves(url: string, index: number, siblings: readonly string[], run: Run) {
  const move = (after: string | null) =>
    void run('移动', () => api('POST', `${url}/move`, { body: { after } }));
  return {
    up: index > 0 ? () => move(siblings[index - 2] ?? null) : null,
    down: index < siblings.length - 1 ? () => move(siblings[index + 1] ?? null) : null,
  };
}

function NewShot({ scene, name }: { scene: Scene; name: string }) {
  const navigate = useNavigate();
  const confirmLeave = useConfirmLeave();
  // 建好一个就换一个编号，不然再点还是同一个。
  const [round, setRound] = useState(0);
  return (
    <NewShotButton
      key={round}
      scene={scene}
      name={name}
      confirmLeave={confirmLeave}
      onCreated={(shot) => {
        setRound(round + 1);
        discardUnsaved();
        // 新的镜头从写内容开始，不管刚才打开的是哪个标签。
        void navigate(`/shots/${shot.id}#content`);
      }}
    />
  );
}

function NewShotButton({
  scene,
  name,
  confirmLeave,
  onCreated,
}: {
  scene: Scene;
  name: string;
  confirmLeave: () => Promise<boolean>;
  onCreated: (shot: Shot) => void;
}) {
  const { create, busy, problem } = useCreate<Shot>(`/api/scenes/${scene.id}/shots`, null);
  async function add() {
    // 建好后会换到新的镜头，所以先确认，不要建好了才问。
    if (!(await confirmLeave())) return;
    const shot = await create({});
    if (shot) onCreated(shot);
  }
  return (
    <>
      <IconButton
        icon={Plus}
        size="small"
        label={`在${name}新建镜头`}
        disabled={busy}
        onClick={() => void add()}
      />
      {problem && (
        <div className="side-heading-problem">
          <Problem text={problem} />
        </div>
      )}
    </>
  );
}

function Item({
  shot,
  isCurrent,
  isStop,
  isJoined,
  isShared,
  chosen,
  busy,
  run,
  onToggle,
}: {
  shot: ListedShot;
  isCurrent: boolean;
  /** 按 Tab 会停在这里。整个列表只停一处，其余用上下键走。 */
  isStop: boolean;
  /** 和上面那个合成一段。 */
  isJoined: boolean;
  /** 和别的镜头合成一段，视频的花费是整段的。 */
  isShared: boolean;
  /** 选中了没有。null 表示不在多选。 */
  chosen: boolean | null;
  busy: boolean;
  run: Run;
  onToggle: (shot: ListedShot) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const { progress } = shot;
  /** 整集预演正放到它。和打开的是两回事：放的时候打开的不变。 */
  const isPlaying = usePlayingShot() === shot.id;
  const isReady = progress !== undefined;
  // 进度到了之后，列表下面会多出花费那几行，再移一次。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 见上
  useEffect(() => {
    if (isCurrent) scrollByPage(row.current, { block: 'nearest' });
  }, [isCurrent, isReady]);
  const { icon: Icon, tone, text } = stateOf(shot);
  const { episode } = useEpisodeShots();
  const attend = episode && progress && attentionPath(episode.work.id, progress);
  // 合成一段的只在第一个写整段的，免得看成要加两遍。
  const spent = describeBriefly(shot.segmentSpending);
  /** 拆开之前一起生成过，那一笔写在前面的镜头上。 */
  const isElsewhere = describeBoth(shot.spending) !== describeBoth(shot.segmentSpending);
  const tabIndex = isStop ? 0 : -1;
  const content = (
    <>
      <VideoThumb videoId={progress?.videoId} atMs={progress?.videoAtMs} />
      <span className="side-text">
        <span className="side-row">
          <span className="side-name">
            <span className="visually-hidden">镜头 </span>
            {shot.number}
            {shot.size && ` · ${SHOT_SIZE_LABELS[shot.size]}`}
          </span>
          {isPlaying ? (
            <span className="side-playing">
              <Volume2 size={12} aria-hidden />
              正在放
            </span>
          ) : (
            spent && (
              <span
                className="side-spent"
                title={`${describeBoth(shot.segmentSpending)}${isShared ? '。合成一段的一起算' : isElsewhere ? '。以前和前面的镜头一起生成的，算在前面' : ''}`}
              >
                {isJoined ? '和上面的一起算' : spent}
              </span>
            )
          )}
          <span className="side-note">{seconds(shot.durationMs)} 秒</span>
        </span>
        <span className="side-note cut">{shot.action || '还没有填写动作'}</span>
        {/* 进度比列表晚到，先占住这一行，不然列表变高，当前的镜头会被挤出去。 */}
        <span className={`side-stage tone-${tone ?? 'none'}`}>
          {Icon && <Icon size={13} aria-hidden />}
          <span className="cut" title={progress?.reasons.join('；')}>
            {text || '…'}
          </span>
        </span>
      </span>
    </>
  );
  const look = classes('side-item', isCurrent && 'active', isJoined && 'joined');
  return (
    <div ref={row} className="shot-row">
      {isJoined && (
        <span className="joined-mark" title="和上面的镜头合成一段生成">
          <Link2 size={12} aria-hidden />
          <span className="visually-hidden">和上面的镜头合成一段生成</span>
        </span>
      )}
      {chosen === null ? (
        <Link
          to={`/shots/${shot.id}`}
          className={look}
          aria-current={isCurrent ? 'page' : undefined}
          tabIndex={tabIndex}
          data-shot={shot.id}
        >
          {content}
        </Link>
      ) : (
        <button
          type="button"
          aria-pressed={chosen}
          className={classes(look, 'choosing', chosen && 'chosen')}
          tabIndex={tabIndex}
          data-shot={shot.id}
          onClick={() => onToggle(shot)}
        >
          {content}
        </button>
      )}
      {chosen === null && <ShotMenu shot={shot} busy={busy} run={run} tabIndex={tabIndex} />}
      {chosen === null && attend && (
        <Link to={attend} className="attend-link shot-attend" tabIndex={tabIndex}>
          去处理<span className="visually-hidden">镜头 {shot.number} 的任务</span>
        </Link>
      )}
    </div>
  );
}

/** 做到哪一步。过期的加上哪里改了，还不能生成的加上缺什么。 */
function stateOf({ progress }: ListedShot) {
  if (!progress) return { icon: null, tone: undefined, text: '' };
  const { icon, tone, text } = lookOfShot(progress);
  const isExpired = progress.stage === 'expired' && tone === 'warn';
  const isIncomplete = progress.stage === 'incomplete' && text === SHOT_STAGE_LABELS.incomplete;
  // 是哪个镜头，这一行已经写了。
  const reason =
    isExpired || isIncomplete ? progress.reasons[0]?.replace(/^镜头 \d+ 的?/, '') : undefined;
  return { icon, tone, text: reason ? `${text}：${reason}` : text };
}

function ShotMenu({
  shot,
  busy,
  run,
  tabIndex,
}: {
  shot: ListedShot;
  busy: boolean;
  run: Run;
  tabIndex: number;
}) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { shots, episodeId } = useEpisodeShots();
  const { pathname } = useLocation();
  const name = `镜头 ${shot.number}`;
  const own = shots.filter((one) => one.scene.id === shot.scene.id);
  const at = own.findIndex((one) => one.id === shot.id);
  async function move(to: number) {
    const plan = planMove(own, shot.id, to);
    if (!plan) return;
    if (plan.kind === 'blocked') return notify(plan.reason, 'bad');
    // 平常的挪动不影响别的，只有段里换先后才要先问。
    const isInside = own.filter((one) => one.segmentId === shot.segmentId).length > 1;
    if (isInside && !(await confirm(plan.question))) return;
    await run('移动', () =>
      api('POST', `/api/shots/${shot.id}/move`, { body: { after: plan.after } }),
    );
  }
  async function remove() {
    const confirmed = await confirm({
      title: `删除${name}？`,
      body: '它的台词也会一起删除，不能恢复。生成过的配音、视频和花费仍然保留在“生成记录”里。',
      confirm: '删除',
      danger: true,
    });
    if (!confirmed) return;
    await run('删除', async () => {
      await api('DELETE', `/api/shots/${shot.id}`).catch(ignoreNotFound);
      if (pathname !== `/shots/${shot.id}`) return;
      // 正在看的就是它：已经确认过删除，写到一半的内容也不要了，去旁边的一个。
      discardUnsaved();
      const at = shots.findIndex((one) => one.id === shot.id);
      const beside = shots[at + 1] ?? shots[at - 1];
      await navigate(
        beside ? `/shots/${beside.id}` : episodeId ? episodeShotsPath(episodeId) : '/works',
        { replace: true, state: { deleted: shot.id } },
      );
    });
  }
  return (
    <span className="shot-menu">
      <Menu
        align="end"
        trigger={
          <IconButton
            icon={Ellipsis}
            size="small"
            label={`${name}的更多操作`}
            disabled={busy}
            tabIndex={tabIndex}
          />
        }
      >
        {at > 0 && (
          <MenuItem icon={ArrowUp} onSelect={() => void move(at - 1)}>
            上移{name}
          </MenuItem>
        )}
        {at < own.length - 1 && (
          <MenuItem icon={ArrowDown} onSelect={() => void move(at + 1)}>
            下移{name}
          </MenuItem>
        )}
        <MenuItem icon={Trash2} danger onSelect={() => void remove()}>
          删除{name}
        </MenuItem>
      </Menu>
    </span>
  );
}

/** 列表里的上下键：换到上一个、下一个镜头。多选时只移动，空格选中。Home 和 End 到两头。 */
function useListKeys({
  shown,
  currentId,
  onToggle,
}: {
  shown: readonly ListedShot[];
  currentId: string | null;
  onToggle: ((shot: ListedShot) => void) | null;
}) {
  const navigate = useNavigate();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const from = (event.target as HTMLElement).dataset.shot;
      if (!from || event.altKey || event.ctrlKey || event.metaKey) return;
      const at = shown.findIndex((shot) => shot.id === from);
      const to = {
        ArrowUp: at - 1,
        ArrowDown: at + 1,
        Home: 0,
        End: shown.length - 1,
      }[event.key];
      const next = to === undefined ? undefined : shown[to];
      if (to === undefined) return;
      event.preventDefault();
      if (!next) return;
      event.currentTarget.querySelector<HTMLElement>(`[data-shot="${next.id}"]`)?.focus();
      if (onToggle) return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        if (next.id !== currentId) void navigate(`/shots/${next.id}`);
      }, OPEN_AFTER_MS);
    },
    [shown, currentId, onToggle, navigate],
  );
  return { onKeyDown };
}
