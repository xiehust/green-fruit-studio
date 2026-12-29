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
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { untilReleased } from '../ui/pointer.ts';
import { useLoad } from '../useLoad.ts';
import { ConfirmBar } from './ConfirmBar.tsx';
import { type OpenDialog, ScriptDialog } from './dialogs.tsx';
import { EditNotices } from './EditNotices.tsx';
import { EditorHeader } from './EditorHeader.tsx';
import { FoundPane } from './FoundPane.tsx';
import { type IssueHandlers, IssuesPane } from './IssuesPane.tsx';
import { ModelNotice } from './ModelNotice.tsx';
import { ScriptWorkspace } from './ScriptWorkspace.tsx';
import { DurationBar, ShotsPane } from './ShotsPane.tsx';
import { SourceLegend, SourcePane } from './SourcePane.tsx';
import { type EpisodeReader, ResplitNotice } from './SplitState.tsx';
import { NO_SELECTION, type Selection } from './selection.ts';
import { type BreakdownEditor, useBreakdown } from './useBreakdown.ts';
import { useRewriting } from './useRewriting.ts';

interface Props {
  episode: ScriptEpisode;
  budget: Budget;
  /** 别的剧本里已经确认过的同一集，例如“第 1 集 重逢”。没有时为空。 */
  confirmedElsewhere: string;
  /** 刚拆好：焦点原来在的地方没有了，放到标题上。 */
  justSplit: boolean;
  sourceHeader: ReactNode;
  /** 没有读到最新内容时的提示。 */
  trouble: ReactNode;
  reader: EpisodeReader;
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
  confirmedElsewhere,
  justSplit,
  sourceHeader,
  trouble,
  reader,
  onShowDraft,
}: Props & { loaded: Breakdown; onReload: () => void }) {
  const editor = useBreakdown(loaded, onReload);
  const rewriting = useRewriting(editor);
  const { content, source, saved, readOnly } = editor;
  const { act, open } = rewriting;
  const run = useCallback((operations: BreakdownOperation[]) => void act(operations), [act]);
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  useNewest(editor, episode, rewriting.isDirty || dialog !== null);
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

  const split = useCallback((shotId: string) => setDialog({ kind: 'split', shotId }), []);
  const handlers: IssueHandlers = {
    onSelect: selectIssue,
    onRun: run,
    // 只是标成看过，不会动到镜头。
    onDismiss: (batches) => batches.every(editor.run),
    onEdit: (target) => openEditor(target),
    characters: content.characters,
  };
  function openEditor({ kind, id }: Extract<IssueOption, { edit: unknown }>['edit']) {
    if (kind === 'scene') return setDialog({ kind: 'scene', sceneId: id });
    if (kind === 'character') return setDialog({ kind: 'character', characterId: id });
    const shot = kind === 'shot' ? id : shots.find((one) => one.lines.some((l) => l.id === id))?.id;
    if (!shot) return;
    selectShot(shot, 'issues');
    void open(shot, kind === 'line' ? id : undefined);
  }
  const undo = useCallback(async () => {
    // 撤不了的只是说明原因，写到一半的不用先问。
    if (editor.isUndoBlocked || (await rewriting.leave())) await editor.undo();
  }, [rewriting.leave, editor.undo, editor.isUndoBlocked]);
  const redo = useCallback(async () => {
    if (await rewriting.leave()) await editor.redo();
  }, [rewriting.leave, editor.redo]);
  const revert = async (version: number) => {
    if (await rewriting.leave()) await editor.revert(version);
  };
  useShortcuts(editor, undo, redo);

  const hasUncovered = issues.some((issue) => issue.code === 'uncovered');
  const title = episodeLabel(episode.order, content.title);
  return (
    <>
      <ScriptWorkspace
        title={`剧本 · ${title}`}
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
            {!readOnly && (
              <IssuesPane
                issues={issues}
                simulated={saved.simulated}
                selection={shown}
                handlers={handlers}
              />
            )}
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
            confirmedElsewhere={confirmedElsewhere}
            usedBy={episode.usedBy}
            isEditing={rewriting.isDirty}
            onShowIssue={(issue) => selectIssue(issue, null)}
            onShowEditing={() => {
              if (rewriting.opened) selectShot(rewriting.opened.shotId, null);
            }}
            onChanged={onReload}
          />
        }
      >
        <EditorHeader
          editor={editor}
          episode={episode}
          focused={justSplit}
          onEditTitle={() => setDialog({ kind: 'title' })}
          reader={reader}
          onShowDraft={onShowDraft}
          onUndo={undo}
          onRedo={redo}
          onRevert={revert}
        />
        <EditNotices editor={editor} rewriting={rewriting} />
        <div className="script-scroll script-main" data-pane>
          {trouble}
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
            rewriting={rewriting}
            onSelect={(shotId) => selectShot(shotId, 'shots')}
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
        onRun={editor.tryRun}
        onResend={editor.unsent ? editor.resend : null}
        onClose={() => setDialog(null)}
      />
    </>
  );
}

/**
 * 列表里的版本比手上的新，就是在别处改过或确认了：等手上的存好，换成最新的。确认之后就不能改，表单会收起来，所以
 * 正写着时先不换，写的内容不会突然没有；点了保存，照常说明没有存上，把写的列出来。
 */
function useNewest(
  { saved, adopt, isSettled }: BreakdownEditor,
  { breakdowns }: ScriptEpisode,
  isWriting: boolean,
) {
  const listed = breakdowns.find(({ id }) => id === saved.id);
  const isConfirmedElsewhere =
    listed !== undefined && listed.episodeId !== null && !saved.confirmed;
  const isBehind =
    listed !== undefined && (isConfirmedElsewhere ? !isWriting : listed.version > saved.version);
  const { id } = saved;
  const version = listed?.version;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 又改了一版时要再读一次
  useEffect(() => {
    if (!isBehind || !isSettled) return;
    const controller = new AbortController();
    const { signal } = controller;
    api<Breakdown>('GET', `/api/breakdowns/${id}`, { signal }).then(
      async (latest) => {
        await untilReleased();
        if (!signal.aborted) adopt(latest);
      },
      (error) => {
        // 没有读到时，下一次变了再读；保存时也会核对，不会盖掉别处的。
        if (!(error instanceof ApiFailure)) throw error;
      },
    );
    return () => controller.abort();
  }, [id, version, isBehind, isSettled, adopt]);
}

/** Ctrl + Z 撤销，Ctrl + Shift + Z 重做。正在输入文字时，由浏览器撤销输入的字。 */
function useShortcuts(
  { readOnly, canUndo, canRedo, isUndoBlocked }: BreakdownEditor,
  undo: () => Promise<void>,
  redo: () => Promise<void>,
) {
  useEffect(() => {
    if (readOnly) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
      const isTyping =
        event.target instanceof Element && event.target.closest('input, textarea, [role=dialog]');
      if (isTyping) return;
      event.preventDefault();
      if (event.shiftKey ? canRedo : canUndo || isUndoBlocked)
        void (event.shiftKey ? redo() : undo());
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [readOnly, undo, redo, canUndo, canRedo, isUndoBlocked]);
}
