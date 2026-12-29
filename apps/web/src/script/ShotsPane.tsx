import {
  type BreakdownContent,
  type BreakdownIssue,
  type BreakdownOperation,
  type DraftScene,
  type DraftShot,
  groupSegments,
  SCENE_SETTING_LABELS,
  type ScriptSource,
  type SegmentLimits,
  seconds,
  shotsOf,
  suggestDurationMs,
} from '@green-fruit/shared';
import { ArrowDown, ArrowUp, Ellipsis, MapPin, Merge, Pencil, Plus, Trash2 } from 'lucide-react';
import { type DragEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { markStyle } from './marks.ts';
import { type ShotActions, ShotCard } from './ShotCard.tsx';
import { ShotForm } from './ShotForm.tsx';
import { reveal, type Selection } from './selection.ts';
import type { BreakdownEditor } from './useBreakdown.ts';
import type { Rewriting } from './useRewriting.ts';

const totalOf = (shots: readonly DraftShot[]) =>
  shots.reduce((sum, shot) => sum + shot.durationMs, 0);

/** 总时长，以及每个镜头占多长。点一段就移到那个镜头；键盘用下面的卡片。 */
export function DurationBar({
  shots,
  selectedId,
  limits,
  onSelect,
}: {
  shots: readonly DraftShot[];
  selectedId: string | null;
  limits: SegmentLimits;
  onSelect: (shotId: string) => void;
}) {
  return (
    <section className="script-duration" aria-label="总时长">
      <p>
        <span>
          总时长 <strong>{seconds(totalOf(shots))} 秒</strong>
        </span>
        <span className="muted">每个镜头建议 2–5 秒，一次最多生成 {seconds(limits.maxMs)} 秒</span>
      </p>
      <div className={classes('script-bar', shots.length > 40 && 'dense')} aria-hidden="true">
        {shots.map((shot, index) => (
          <button
            key={shot.id}
            type="button"
            tabIndex={-1}
            className={shot.id === selectedId ? 'selected' : undefined}
            style={{ ...markStyle(index), flexGrow: shot.durationMs }}
            title={`镜头 ${index + 1}，${seconds(shot.durationMs)} 秒`}
            onClick={() => onSelect(shot.id)}
          >
            {shots.length <= 40 && index + 1}
          </button>
        ))}
      </div>
    </section>
  );
}

/** 场和镜头卡片。 */
export function ShotsPane({
  editor,
  content,
  source,
  issues,
  selection,
  limits,
  rewriting,
  onSelect,
  onSplit,
  onEditScene,
}: {
  editor: BreakdownEditor;
  content: BreakdownContent;
  source: ScriptSource;
  issues: readonly BreakdownIssue[];
  selection: Selection;
  limits: SegmentLimits;
  rewriting: Rewriting;
  onSelect: (shotId: string) => void;
  onSplit: (shotId: string) => void;
  onEditScene: (sceneId: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const shots = useMemo(() => shotsOf(content), [content]);
  const { readOnly } = editor;
  /** 拖到哪里：放在这个镜头的前面还是后面。 */
  const [drop, setDrop] = useState<{ shotId: string; edge: 'before' | 'after' } | null>(null);
  const dragging = useRef<string | null>(null);
  /** 操作之后焦点要去的镜头。它可能是刚建的，等画出来再移。 */
  const focusNext = useRef<string | null>(null);

  // 卡片用的操作始终是同一个对象，里面再读最新的内容。
  const now = useRef({ content, shots, rewriting, source, onSelect, onSplit });
  now.current = { content, shots, rewriting, source, onSelect, onSplit };
  const [actions] = useState<ShotActions>(() => {
    const sceneOf = (shotId: string) =>
      now.current.content.scenes.find((scene) => scene.shots.some((shot) => shot.id === shotId));
    const moveBy = (shotId: string, step: 1 | -1) => {
      const { scenes } = now.current.content;
      const scene = sceneOf(shotId);
      if (!scene) return;
      const index = scene.shots.findIndex((shot) => shot.id === shotId);
      const swap = scene.shots[index + step];
      let sceneId = scene.id;
      let after: string | null;
      if (swap) {
        after = step === 1 ? swap.id : (scene.shots[index - 2]?.id ?? null);
      } else {
        // 到了一场的头尾，再挪就进到前一场的最后，或后一场的最前。
        const next = scenes[scenes.indexOf(scene) + step];
        if (!next) return;
        sceneId = next.id;
        after = step === 1 ? null : (next.shots.at(-1)?.id ?? null);
      }
      void now.current.rewriting.act([{ type: 'move_shot', shotId, sceneId, after }], () => {
        focusNext.current = shotId;
      });
    };
    return {
      select: (shotId) => now.current.onSelect(shotId),
      run: (operations) => void now.current.rewriting.act(operations),
      edit: (shotId, lineId) => void now.current.rewriting.open(shotId, lineId),
      split: (shotId) => now.current.onSplit(shotId),
      remove: (shotId) => {
        const all = now.current.shots;
        const index = all.findIndex((shot) => shot.id === shotId);
        const next = all[index + 1] ?? all[index - 1];
        void now.current.rewriting.act([{ type: 'remove_shot', shotId }], () => {
          // 焦点移到相邻的镜头，不会掉回页面开头。
          focusNext.current = next?.id ?? null;
          if (next) now.current.onSelect(next.id);
        });
      },
      moveBy,
      suggest: (shotId) => {
        const shot = now.current.shots.find((one) => one.id === shotId);
        return shot ? suggestDurationMs(now.current.source, shot) : 0;
      },
      dragStart: (event, shotId) => {
        dragging.current = shotId;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', shotId);
        const card = event.currentTarget.closest('.script-shot');
        if (card) event.dataTransfer.setDragImage(card, 24, 24);
      },
      dragOver: (event, shotId) => {
        if (!dragging.current) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        const edge = event.clientY < box.top + box.height / 2 ? 'before' : 'after';
        setDrop((current) =>
          current?.shotId === shotId && current.edge === edge ? current : { shotId, edge },
        );
      },
    };
  });

  function onDrop(event: DragEvent) {
    const shotId = dragging.current;
    dragging.current = null;
    setDrop(null);
    if (!shotId || !drop) return;
    event.preventDefault();
    const scene = content.scenes.find((one) => one.shots.some((shot) => shot.id === drop.shotId));
    if (!scene || drop.shotId === shotId) return;
    const others = scene.shots.filter((shot) => shot.id !== shotId);
    const at = others.findIndex((shot) => shot.id === drop.shotId);
    const after = others[drop.edge === 'after' ? at : at - 1]?.id ?? null;
    void rewriting.act([{ type: 'move_shot', shotId, sceneId: scene.id, after }]);
  }

  /** 加好之后马上改写它，所以别的镜头写了一半时先问。 */
  async function addShot(sceneId: string) {
    if (!(await rewriting.leave())) return;
    const { content: latest, onSelect: select } = now.current;
    const scene = latest.scenes.find((one) => one.id === sceneId);
    const after = scene?.shots.at(-1)?.id ?? null;
    // 编号由内容里的 nextId 依次分配，所以提前知道新镜头的编号。
    const id = `shot${latest.nextId}`;
    await rewriting.act([{ type: 'add_shot', sceneId, after, paragraphs: [] }], () => {
      focusNext.current = id;
      select(id);
      void rewriting.open(id);
    });
  }

  const { shotId: selectedId, from } = selection;
  useEffect(() => {
    if (!selectedId || from === 'shots') return;
    reveal(root.current?.querySelector(`[data-shot="${selectedId}"]`));
  }, [selectedId, from]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 内容变了、画出来之后再移焦点
  useEffect(() => {
    const id = focusNext.current;
    if (!id) return;
    focusNext.current = null;
    root.current?.querySelector<HTMLElement>(`[data-focus="${id}"]`)?.focus();
  }, [content]);

  function onKeyDown(event: KeyboardEvent) {
    const step = ({ ArrowDown: 1, ArrowUp: -1 } as const)[event.key as 'ArrowDown' | 'ArrowUp'];
    const id = event.target instanceof HTMLElement ? event.target.dataset.focus : undefined;
    if (!step || !id) return;
    event.preventDefault();
    if (event.altKey) {
      if (!readOnly) actions.moveBy(id, step);
      return;
    }
    const next = shots[shots.findIndex((shot) => shot.id === id) + step];
    if (!next) return;
    onSelect(next.id);
    root.current?.querySelector<HTMLElement>(`[data-focus="${next.id}"]`)?.focus();
  }

  const numbers = useMemo(() => new Map(shots.map((shot, index) => [shot.id, index + 1])), [shots]);
  /** 每个镜头和前面的哪几个合成一段。 */
  const joined = useMemo(() => {
    const map = new Map<string, string>();
    for (const scene of content.scenes) {
      for (const group of groupSegments(scene.shots, limits)) {
        for (const [index, shot] of group.entries()) {
          if (index > 0) {
            map.set(
              shot.id,
              group
                .slice(0, index)
                .map((one) => numbers.get(one.id))
                .join('、'),
            );
          }
        }
      }
    }
    return map;
  }, [content.scenes, limits, numbers]);
  const tooLong = new Set(
    issues.filter((one) => one.code === 'speech_too_long').flatMap((one) => one.shotIds),
  );
  const flagged = new Set(
    issues.filter((one) => one.code !== 'uncovered').flatMap((one) => one.shotIds.slice(0, 1)),
  );
  const focusable = numbers.has(selectedId ?? '') ? selectedId : (shots[0]?.id ?? null);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 里面的按钮接收键盘，这里只是统一处理方向键
    <div
      className="script-scenes"
      ref={root}
      onKeyDown={onKeyDown}
      onDrop={onDrop}
      onDragEnd={() => {
        dragging.current = null;
        setDrop(null);
      }}
    >
      {content.scenes.map((scene, sceneIndex) => (
        <section key={scene.id} className="script-scene" aria-label={`第 ${sceneIndex + 1} 场`}>
          <SceneHeader
            scene={scene}
            index={sceneIndex}
            scenes={content.scenes}
            readOnly={readOnly}
            run={(operations) => void rewriting.act(operations)}
            onEdit={() => onEditScene(scene.id)}
            onAddShot={() => void addShot(scene.id)}
          />
          <ol className="script-shots">
            {scene.shots.map((shot, index) => {
              const number = numbers.get(shot.id) ?? 0;
              return (
                <ShotCard
                  key={shot.id}
                  shot={shot}
                  number={number}
                  characters={content.characters}
                  source={source}
                  selected={shot.id === selectedId}
                  focusable={shot.id === focusable}
                  readOnly={readOnly}
                  isFirst={number === 1}
                  isLast={number === shots.length}
                  isFirstInScene={index === 0}
                  isLastInScene={index === scene.shots.length - 1}
                  joined={joined.get(shot.id) ?? ''}
                  tooLong={tooLong.has(shot.id)}
                  flagged={flagged.has(shot.id)}
                  dropEdge={drop?.shotId === shot.id ? drop.edge : null}
                  actions={actions}
                  editor={
                    rewriting.opened?.shotId === shot.id ? (
                      <ShotForm
                        shot={shot}
                        content={content}
                        source={source}
                        lineId={rewriting.opened.lineId}
                        draft={rewriting.edits}
                        onDraft={rewriting.onDraft}
                        isBlocked={editor.unsent !== null}
                        onRun={editor.tryRun}
                        onClose={() => {
                          focusNext.current = shot.id;
                          rewriting.close();
                          root.current
                            ?.querySelector<HTMLElement>(`[data-focus="${shot.id}"]`)
                            ?.focus();
                        }}
                      />
                    ) : null
                  }
                />
              );
            })}
          </ol>
          {scene.shots.length === 0 && <p className="script-empty-scene">这一场还没有镜头。</p>}
        </section>
      ))}
    </div>
  );
}

function SceneHeader({
  scene,
  index,
  scenes,
  readOnly,
  run,
  onEdit,
  onAddShot,
}: {
  scene: DraftScene;
  index: number;
  scenes: readonly DraftScene[];
  readOnly: boolean;
  run: (operations: BreakdownOperation[]) => void;
  onEdit: () => void;
  onAddShot: () => void;
}) {
  const name = `第 ${index + 1} 场`;
  const facts = [scene.time, scene.setting && SCENE_SETTING_LABELS[scene.setting]].filter(Boolean);
  const before = scenes[index - 1];
  const after = scenes[index + 1];
  return (
    <header className="script-scene-header">
      <span className="script-place" aria-hidden="true">
        <MapPin size={15} />
      </span>
      <div className="script-scene-text">
        <h2>
          {name}
          <span>{scene.location || '还没写地点'}</span>
          {facts.length > 0 && ` · ${facts.join(' · ')}`}
        </h2>
        <p className="muted">
          {scene.shots.length} 个镜头 · {seconds(totalOf(scene.shots))} 秒
        </p>
      </div>
      {!readOnly && (
        <>
          <Button size="small" variant="quiet" icon={Plus} onClick={onAddShot}>
            加镜头
          </Button>
          <Menu
            align="end"
            trigger={
              <button
                type="button"
                className="button quiet small icon-only"
                aria-label={`${name}的更多操作`}
              >
                <Ellipsis size={15} aria-hidden />
              </button>
            }
          >
            <MenuItem icon={Pencil} onSelect={onEdit}>
              改地点和时间
            </MenuItem>
            {after && (
              <MenuItem
                icon={Merge}
                onSelect={() => run([{ type: 'merge_scene', sceneId: scene.id }])}
              >
                和下一场合并
              </MenuItem>
            )}
            {before && (
              <MenuItem
                icon={ArrowUp}
                onSelect={() =>
                  run([
                    {
                      type: 'move_scene',
                      sceneId: scene.id,
                      after: scenes[index - 2]?.id ?? null,
                    },
                  ])
                }
              >
                整场往前挪
              </MenuItem>
            )}
            {after && (
              <MenuItem
                icon={ArrowDown}
                onSelect={() => run([{ type: 'move_scene', sceneId: scene.id, after: after.id }])}
              >
                整场往后挪
              </MenuItem>
            )}
            <MenuItem
              icon={Plus}
              onSelect={() =>
                run([{ type: 'add_scene', after: scene.id, location: scene.location }])
              }
            >
              在后面加一场
            </MenuItem>
            <MenuItem
              icon={Trash2}
              danger
              onSelect={() => run([{ type: 'remove_scene', sceneId: scene.id }])}
            >
              删除这一场
            </MenuItem>
          </Menu>
        </>
      )}
    </header>
  );
}
