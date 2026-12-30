import type { Breakdown, ScriptEpisode } from '@green-fruit/shared';
import { shotsOf } from '@green-fruit/shared';
import { History, Info, Pencil, Redo2, RefreshCw, Undo2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Problem } from '../Problems.tsx';
import { UnconfirmedNotice } from '../UnconfirmedNotice.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useConfirm } from '../ui/Dialog.tsx';
import { Menu, MenuHeading, MenuItem } from '../ui/Menu.tsx';
import { Popover } from '../ui/Popover.tsx';
import { ModelNotice } from './ModelNotice.tsx';
import { type EpisodeReader, isSplitting, useSplit } from './SplitState.tsx';
import { describeEstimate, describeSplitCost, describeTokens } from './split-job.ts';
import type { BreakdownEditor } from './useBreakdown.ts';

/** 存好了没有。任何宽度都看得到。 */
function saveState({ queue, unsent, lost }: BreakdownEditor): string {
  if (unsent || lost) return '没有保存';
  return queue.length > 0 ? '正在保存…' : '已保存';
}

/** 中间一栏的标题：拆成几场几个镜头、怎么拆的、存好了没有，以及撤销、历史和重新拆。 */
export function EditorHeader({
  editor,
  episode,
  focused,
  onEditTitle,
  reader,
  onShowDraft,
  onUndo,
  onRedo,
  onRevert,
}: {
  editor: BreakdownEditor;
  episode: ScriptEpisode;
  /** 出现时把焦点放到标题上。 */
  focused: boolean;
  onEditTitle: () => void;
  reader: EpisodeReader;
  onShowDraft: (breakdownId: string) => void;
  onUndo: () => Promise<void>;
  onRedo: () => Promise<void>;
  onRevert: (version: number) => Promise<void>;
}) {
  const { content, saved, readOnly } = editor;
  const ask = useConfirm();
  const { split, busy, blocked, problem, unconfirmed } = useSplit(episode, reader);
  const { model } = episode;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // 正在用键盘做别的事时不抢。
    if (focused && document.activeElement === document.body) heading.current?.focus();
  }, [focused]);
  async function resplit() {
    const confirmed = await ask({
      title: '重新拆这一集？',
      body: `会得到新的一份拆分稿，现在这份和改过的内容都还在，随时能换回来。用 ${model.modelLabel}，${describeEstimate(model, [episode])}。`,
      confirm: '重新拆',
      paid: !model.simulated,
    });
    if (confirmed) await split();
  }
  return (
    <>
      <header className="script-pane-header script-editor-header">
        <h1 ref={heading} tabIndex={-1}>
          拆成 {content.scenes.length} 场、{shotsOf(content).length} 个镜头
        </h1>
        <SplitInfo saved={saved} episode={episode} />
        {!readOnly && (
          <span
            className={classes(
              'script-save-state',
              editor.unsent !== null || editor.lost !== null ? 'unsaved' : undefined,
            )}
            role="status"
          >
            {saveState(editor)}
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
                disabled={!editor.canUndo && !editor.isUndoBlocked}
                onClick={() => void onUndo()}
              />
              <IconButton
                size="small"
                icon={Redo2}
                label="重做（Ctrl + Shift + Z）"
                disabled={!editor.canRedo}
                onClick={() => void onRedo()}
              />
              <Versions saved={saved} onRevert={onRevert} />
            </>
          )}
          <Button
            size="small"
            variant="quiet"
            className="outlined"
            icon={RefreshCw}
            disabled={blocked || isSplitting(episode) || model.problem !== null}
            onClick={() => void resplit()}
          >
            重新拆
          </Button>
        </div>
      </header>
      {(problem || unconfirmed || model.problem) && (
        <div className="script-header-problem">
          <Problem text={problem} />
          <UnconfirmedNotice unconfirmed={unconfirmed} busy={busy} />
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
          unlocked
          key={draft.id}
          note={draft.id === currentId ? '现在' : draft.episodeId ? '已确认' : undefined}
          onSelect={() => {
            if (draft.id !== currentId) onShow(draft.id);
          }}
        >
          第 {orderOf(index)} 份 · {draft.scenes} 场 {draft.shots} 个镜头 ·{' '}
          {new Date(draft.createdAt).toLocaleString('zh-CN')}
        </MenuItem>
      ))}
    </Menu>
  );
}

/** 以前的每一版，可以退回去。退回也是新的一版，所以还能再退回来。 */
function Versions({
  saved: { history, version },
  onRevert,
}: {
  saved: Breakdown;
  onRevert: (version: number) => Promise<void>;
}) {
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
            if (one.version !== version) void onRevert(one.version);
          }}
        >
          {one.version}. {one.label}
        </MenuItem>
      ))}
    </Menu>
  );
}
