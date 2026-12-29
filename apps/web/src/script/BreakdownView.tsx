import {
  type Breakdown,
  type BreakdownIssue,
  type BreakdownOperation,
  type Budget,
  checkBreakdown,
  episodeLabel,
  type IssueOption,
  type ScriptEpisode,
  shotsOf,
} from '@green-fruit/shared';
import { History, Info, Pencil, Redo2, RefreshCw, Undo2 } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LoadedView } from '../LoadedView.tsx';
import { Problem } from '../Problems.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { Menu, MenuHeading, MenuItem } from '../ui/Menu.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Popover } from '../ui/Popover.tsx';
import { useLoad } from '../useLoad.ts';
import { ConfirmBar } from './ConfirmBar.tsx';
import { type OpenDialog, ScriptDialog } from './dialogs.tsx';
import { FoundPane } from './FoundPane.tsx';
import { type IssueHandlers, IssuesPane } from './IssuesPane.tsx';
import { ModelNotice } from './ModelNotice.tsx';
import { ScriptWorkspace } from './ScriptWorkspace.tsx';
import { DurationBar, ShotsPane } from './ShotsPane.tsx';
import { SourceLegend, SourcePane } from './SourcePane.tsx';
import { isSplitting, ResplitNotice, useSplit } from './SplitState.tsx';
import { NO_SELECTION, type Selection } from './selection.ts';
import { describeEstimate, describeSplitCost, describeTokens } from './split-job.ts';
import { type BreakdownEditor, useBreakdown } from './useBreakdown.ts';

interface Props {
  episode: ScriptEpisode;
  budget: Budget;
  sourceHeader: ReactNode;
  /** 没有读到最新内容时的提示。 */
  trouble: ReactNode;
  onEpisodeChanged: () => Promise<void>;
  onShowDraft: (breakdownId: string) => void;
}

/** 一份拆分稿。在别处确认过之后重新读取。 */
export function BreakdownView({ id, ...props }: Props & { id: string }) {
  const { state, reload } = useLoad<Breakdown>(`/api/breakdowns/${encodeURIComponent(id)}`);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Editor loaded={loaded} onReload={reload} {...props} />}
    </LoadedView>
  );
}

function Editor({
  loaded,
  onReload,
  episode,
  budget,
  sourceHeader,
  trouble,
  onEpisodeChanged,
  onShowDraft,
}: Props & { loaded: Breakdown; onReload: () => void }) {
  const editor = useBreakdown(loaded, onReload);
  const { content, source, saved, readOnly, run } = editor;
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const [editing, setEditing] = useState<{ shotId: string; lineId: string | undefined } | null>(
    null,
  );
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const { known, limits } = saved;
  const issues = useMemo(
    () => (readOnly ? [] : checkBreakdown({ source, content, known, limits })),
    [readOnly, source, content, known, limits],
  );
  const shots = useMemo(() => shotsOf(content), [content]);

  // 点原文、镜头和问题时用的都是最新的内容，但函数本身不变，几百个镜头才不用重画。
  const now = useRef({ shots, issues });
  now.current = { shots, issues };
  const selectShot = useCallback((shotId: string, from: Selection['from']) => {
    const shot = now.current.shots.find((one) => one.id === shotId);
    setSelection({ shotId, paragraphs: shot?.paragraphs ?? [], issueKey: null, from });
  }, []);
  const selectParagraph = useCallback((number: number) => {
    const { shots: all, issues: found } = now.current;
    const shot = all.find((one) => one.paragraphs.includes(number));
    // 没有镜头的，移到说它的那个问题。
    const issue = shot ? undefined : found.find((one) => one.paragraphs.includes(number));
    setSelection({
      shotId: shot?.id ?? null,
      paragraphs: shot?.paragraphs ?? [number],
      issueKey: issue?.key ?? null,
      from: 'source',
    });
  }, []);
  const selectIssue = useCallback((issue: BreakdownIssue, from: Selection['from'] = 'issues') => {
    const shotId = issue.shotIds[0] ?? null;
    const shot = now.current.shots.find((one) => one.id === shotId);
    setSelection({
      shotId,
      paragraphs: issue.paragraphs.length > 0 ? issue.paragraphs : (shot?.paragraphs ?? []),
      issueKey: issue.key,
      from,
    });
  }, []);

  // 选中的镜头改了、没了，标出来的原文跟着变。
  const selected = shots.find((shot) => shot.id === selection.shotId);
  const shown: Selection = {
    ...selection,
    shotId: selected?.id ?? null,
    paragraphs: selection.issueKey || !selected ? selection.paragraphs : selected.paragraphs,
  };

  const edit = useCallback((shotId: string | null, lineId?: string) => {
    setEditing(shotId ? { shotId, lineId } : null);
  }, []);
  const split = useCallback((shotId: string) => setDialog({ kind: 'split', shotId }), []);
  const handlers: IssueHandlers = {
    onSelect: selectIssue,
    onRun: run,
    onEdit: (target) => openEditor(target),
  };
  function openEditor({ kind, id }: Extract<IssueOption, { edit: unknown }>['edit']) {
    if (kind === 'scene') return setDialog({ kind: 'scene', sceneId: id });
    if (kind === 'character') return setDialog({ kind: 'character', characterId: id });
    const shot = kind === 'shot' ? id : shots.find((one) => one.lines.some((l) => l.id === id))?.id;
    if (!shot) return;
    selectShot(shot, 'issues');
    edit(shot, kind === 'line' ? id : undefined);
  }
  useShortcuts(editor);

  const hasUncovered = issues.some((issue) => issue.code === 'uncovered');
  const title = episodeLabel(episode.order, content.title);
  return (
    <>
      <ScriptWorkspace
        title={`剧本 · ${title}`}
        inert={editor.reverting}
        side={
          <section className="side script-side" aria-label="原文">
            {sourceHeader}
            <div className="script-scroll" data-pane>
              <SourcePane
                source={source}
                content={content}
                issues={issues}
                selection={shown}
                readOnly={readOnly}
                onSelect={selectParagraph}
                onRun={run}
                onMarkLine={(paragraph, shotId) => setDialog({ kind: 'line', paragraph, shotId })}
              />
            </div>
            <SourceLegend hasUncovered={hasUncovered} />
          </section>
        }
        inspectorLabel="要你看的和识别到的"
        inspector={
          <div className="script-scroll" data-pane>
            {!readOnly && <IssuesPane issues={issues} selection={shown} handlers={handlers} />}
            <FoundPane
              content={content}
              known={known}
              readOnly={readOnly}
              onCharacter={(characterId) => setDialog({ kind: 'character', characterId })}
              onLocations={() => setDialog({ kind: 'locations' })}
              onProps={() => setDialog({ kind: 'props' })}
            />
          </div>
        }
        footer={
          <ConfirmBar
            editor={editor}
            issues={issues}
            budget={budget}
            isEditing={editing !== null}
            onShowIssue={(issue) => selectIssue(issue, null)}
            onShowEditing={() => editing && selectShot(editing.shotId, null)}
            onChanged={onReload}
          />
        }
      >
        <EditorHeader
          editor={editor}
          episode={episode}
          onEditTitle={() => setDialog({ kind: 'title' })}
          onEpisodeChanged={onEpisodeChanged}
          onShowDraft={onShowDraft}
        />
        <div className="script-scroll script-main" data-pane>
          {trouble}
          <EditTrouble editor={editor} />
          <ResplitNotice episode={episode} currentId={saved.id} onShow={onShowDraft} />
          {saved.simulated && episode.model.simulated && !readOnly && (
            <ModelNotice
              model={episode.model}
              workId={episode.work.id}
              scriptEpisodeId={episode.id}
            />
          )}
          {shots.length > 0 && (
            <DurationBar
              shots={shots}
              selectedId={shown.shotId}
              limits={limits}
              onSelect={(shotId) => selectShot(shotId, null)}
            />
          )}
          <ShotsPane
            editor={editor}
            content={content}
            source={source}
            issues={issues}
            selection={shown}
            limits={limits}
            editing={editing}
            onSelect={(shotId) => selectShot(shotId, 'shots')}
            onEdit={edit}
            onSplit={split}
            onEditScene={(sceneId) => setDialog({ kind: 'scene', sceneId })}
          />
        </div>
      </ScriptWorkspace>
      <ScriptDialog
        dialog={dialog}
        content={content}
        source={source}
        known={known}
        onRun={(operations: BreakdownOperation[]) => run(operations)}
        onClose={() => setDialog(null)}
      />
    </>
  );
}

/** Ctrl + Z 撤销，Ctrl + Shift + Z 重做。正在输入文字时，由浏览器撤销输入的字。 */
function useShortcuts({ readOnly, undo, redo, canUndo, canRedo }: BreakdownEditor) {
  useEffect(() => {
    if (readOnly) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
      const isTyping =
        event.target instanceof Element && event.target.closest('input, textarea, [role=dialog]');
      if (isTyping) return;
      event.preventDefault();
      if (event.shiftKey ? canRedo : canUndo) void (event.shiftKey ? redo() : undo());
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [readOnly, undo, redo, canUndo, canRedo]);
}

function EditTrouble({ editor }: { editor: BreakdownEditor }) {
  const { trouble, retry, dismissTrouble } = editor;
  if (!trouble) return null;
  return (
    <Notice tone={trouble.retry === 'redo' ? 'warning' : 'error'} role="alert">
      <p>{trouble.text}</p>
      <div className="actions">
        {trouble.retry && (
          <Button size="small" onClick={retry}>
            {trouble.retry === 'redo' ? '在最新的上面再做一次' : '再保存一次'}
          </Button>
        )}
        {trouble.retry !== 'resend' && (
          <Button size="small" variant="quiet" onClick={dismissTrouble}>
            知道了
          </Button>
        )}
      </div>
    </Notice>
  );
}

function EditorHeader({
  editor,
  episode,
  onEditTitle,
  onEpisodeChanged,
  onShowDraft,
}: {
  editor: BreakdownEditor;
  episode: ScriptEpisode;
  onEditTitle: () => void;
  onEpisodeChanged: () => Promise<void>;
  onShowDraft: (breakdownId: string) => void;
}) {
  const { content, saved, readOnly, queue } = editor;
  const ask = useConfirm();
  const { split, busy, problem } = useSplit(episode, onEpisodeChanged);
  const { model } = episode;
  async function resplit() {
    const confirmed = await ask({
      title: '重新拆这一集？',
      body: `会得到新的一份拆分稿，现在这份和改过的内容都还在，随时能换回来。用 ${model.modelLabel}，${describeEstimate(model, [episode])}。`,
      confirm: '重新拆',
    });
    if (confirmed) await split();
  }
  return (
    <>
      <header className="script-pane-header script-editor-header">
        <h1>
          拆成 {content.scenes.length} 场、{shotsOf(content).length} 个镜头
        </h1>
        <SplitInfo saved={saved} episode={episode} />
        {!readOnly && (
          <span className="script-save-state" role="status">
            {queue.length > 0 ? '正在保存…' : saved.version > 1 ? '已保存' : ''}
          </span>
        )}
        <div className="script-header-actions">
          <Drafts episode={episode} currentId={saved.id} onShow={onShowDraft} />
          {!readOnly && (
            <>
              <IconButton size="small" icon={Pencil} label="改这一集的标题" onClick={onEditTitle} />
              <IconButton
                size="small"
                icon={Undo2}
                label="撤销（Ctrl + Z）"
                disabled={!editor.canUndo}
                onClick={() => void editor.undo()}
              />
              <IconButton
                size="small"
                icon={Redo2}
                label="重做（Ctrl + Shift + Z）"
                disabled={!editor.canRedo}
                onClick={() => void editor.redo()}
              />
              <Versions editor={editor} />
            </>
          )}
          <Button
            size="small"
            variant="quiet"
            className="outlined"
            icon={RefreshCw}
            disabled={busy || isSplitting(episode) || model.problem !== null}
            onClick={() => void resplit()}
          >
            重新拆
          </Button>
        </div>
      </header>
      {(problem || model.problem) && (
        <div className="script-header-problem">
          <Problem text={problem} />
          {model.problem && (
            <ModelNotice model={model} workId={episode.work.id} scriptEpisodeId={episode.id} />
          )}
        </div>
      )}
    </>
  );
}

/** 怎么拆出来的：用了哪个模型、多少用量、多少钱，以及模型没有做好的地方。 */
function SplitInfo({ saved, episode }: { saved: Breakdown; episode: ScriptEpisode }) {
  const job = episode.jobs.find(({ id }) => id === saved.jobId);
  return (
    <Popover
      title="这一份是怎么拆的"
      trigger={
        <button type="button" className="script-origin">
          <span>
            {saved.simulated ? '按格式拆的' : 'AI 拆的'}
            <span className="script-origin-more">，你可以改</span>
          </span>
          <Info size={13} aria-hidden />
        </button>
      }
    >
      <dl className="script-origin-facts">
        <div>
          <dt>模型</dt>
          <dd>{saved.modelLabel}</dd>
        </div>
        <div>
          <dt>时间</dt>
          <dd>{new Date(saved.createdAt).toLocaleString('zh-CN')}</dd>
        </div>
        {job && (
          <>
            <div>
              <dt>用量</dt>
              <dd>{describeTokens(job)}</dd>
            </div>
            <div>
              <dt>花费</dt>
              <dd>{describeSplitCost(job)}</dd>
            </div>
          </>
        )}
      </dl>
      {saved.problems.length > 0 && (
        <details className="fold">
          <summary>模型没有做好的地方（{saved.problems.length}）</summary>
          <ul className="script-model-problems">
            {saved.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </details>
      )}
    </Popover>
  );
}

/** 重新拆过几次时，换着看各份。 */
function Drafts({
  episode: { breakdowns },
  currentId,
  onShow,
}: {
  episode: ScriptEpisode;
  currentId: string;
  onShow: (breakdownId: string) => void;
}) {
  if (breakdowns.length < 2) return null;
  const orderOf = (index: number) => breakdowns.length - index;
  const current = breakdowns.findIndex(({ id }) => id === currentId);
  return (
    <Menu
      align="end"
      trigger={
        <button type="button" className="button quiet small outlined">
          第 {orderOf(current)} 份，共 {breakdowns.length} 份
        </button>
      }
    >
      <MenuHeading>每次重新拆都是新的一份</MenuHeading>
      {breakdowns.map((draft, index) => (
        <MenuItem
          key={draft.id}
          note={draft.id === currentId ? '现在' : draft.episodeId ? '已确认' : undefined}
          onSelect={() => onShow(draft.id)}
        >
          第 {orderOf(index)} 份 · {draft.scenes} 场 {draft.shots} 个镜头 ·{' '}
          {new Date(draft.createdAt).toLocaleString('zh-CN')}
        </MenuItem>
      ))}
    </Menu>
  );
}

/** 以前的每一版，可以退回去。退回也是新的一版，所以还能再退回来。 */
function Versions({ editor }: { editor: BreakdownEditor }) {
  const { history, version } = editor.saved;
  return (
    <Menu
      align="end"
      trigger={
        <button
          type="button"
          className="button quiet small icon-only"
          aria-label="以前的版本"
          title="以前的版本"
        >
          <History size={14} aria-hidden />
        </button>
      }
    >
      <MenuHeading>退回到以前的样子，之后还能再退回来</MenuHeading>
      {history.map((one) => (
        <MenuItem
          key={one.version}
          note={
            one.version === version
              ? '现在'
              : new Date(one.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
          }
          onSelect={() => {
            if (one.version !== version) void editor.revert(one.version);
          }}
        >
          {one.version}. {one.label}
        </MenuItem>
      ))}
    </Menu>
  );
}
