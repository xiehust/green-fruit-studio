import {
  type BreakdownOperation,
  CAMERA_MOVE_LABELS,
  type DraftCharacter,
  type DraftShot,
  lineText,
  type ScriptSource,
  SHOT_SIZE_LABELS,
  SHOT_SIZES,
  seconds,
} from '@green-fruit/shared';
import {
  ArrowDown,
  ArrowUp,
  CornerDownRight,
  Ellipsis,
  GripVertical,
  Link2,
  Merge,
  Pencil,
  Split,
  Trash2,
} from 'lucide-react';
import { type DragEvent, memo, type ReactNode } from 'react';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { markStyle } from './marks.ts';

/** 镜头卡片要用的操作。整个页面里不变，所以改一个镜头不会重画其他的。 */
export interface ShotActions {
  select: (shotId: string) => void;
  run: (operations: BreakdownOperation[]) => boolean;
  edit: (shotId: string | null, lineId?: string) => void;
  split: (shotId: string) => void;
  remove: (shotId: string) => void;
  moveBy: (shotId: string, step: 1 | -1) => void;
  /** 建议的时长，按台词和动作算。 */
  suggest: (shotId: string) => number;
  dragStart: (event: DragEvent, shotId: string) => void;
  dragOver: (event: DragEvent, shotId: string) => void;
}

const DURATIONS = [2000, 3000, 4000, 5000, 6000, 8000, 10_000];

export const ShotCard = memo(function ShotCard({
  shot,
  number,
  characters,
  source,
  selected,
  focusable,
  readOnly,
  isFirst,
  isLast,
  isFirstInScene,
  isLastInScene,
  joined,
  tooLong,
  flagged,
  dropEdge,
  editor,
  actions,
}: {
  shot: DraftShot;
  number: number;
  characters: readonly DraftCharacter[];
  source: ScriptSource;
  selected: boolean;
  focusable: boolean;
  readOnly: boolean;
  isFirst: boolean;
  isLast: boolean;
  isFirstInScene: boolean;
  isLastInScene: boolean;
  /** 和前面的哪几个镜头合成一个生成段，例如“7”。各自一段时为空。 */
  joined: string;
  tooLong: boolean;
  /** 还有别的问题要看。 */
  flagged: boolean;
  dropEdge: 'before' | 'after' | null;
  /** 正在改写时，代替内容显示的表单。 */
  editor: ReactNode;
  actions: ShotActions;
}) {
  const size = shot.size ? SHOT_SIZE_LABELS[shot.size] : '未定景别';
  const canEdit = selected && !readOnly;
  return (
    <li
      className={classes(
        'script-shot',
        selected && 'selected',
        dropEdge ? `drop-${dropEdge}` : undefined,
      )}
      style={markStyle(number - 1)}
      data-shot={shot.id}
      onDragOver={(event) => actions.dragOver(event, shot.id)}
    >
      <div className="script-shot-head">
        <button
          type="button"
          className="script-shot-number"
          tabIndex={focusable ? 0 : -1}
          data-focus={shot.id}
          aria-current={selected ? 'true' : undefined}
          aria-label={`镜头 ${number}：${shot.action || '没有动作'}`}
          onClick={() => actions.select(shot.id)}
        >
          {number}
        </button>
        <div className="script-shot-facts">
          {canEdit && !editor ? (
            <QuickSize shot={shot} label={size} actions={actions} />
          ) : (
            <Badge>{size}</Badge>
          )}
          {canEdit && !editor ? (
            <QuickDuration shot={shot} actions={actions} />
          ) : (
            <span className="script-shot-time">{seconds(shot.durationMs)} 秒</span>
          )}
          {shot.cameraMove && shot.cameraMove !== 'static' && (
            <span className="script-shot-move">{CAMERA_MOVE_LABELS[shot.cameraMove]}</span>
          )}
        </div>
      </div>
      {editor ?? (
        <div className="script-shot-body">
          <p className={classes('script-shot-action', shot.action === '' && 'muted')}>
            {shot.action || '还没有写动作'}
          </p>
          {shot.lines.length > 0 && (
            <ul className="script-lines">
              {shot.lines.map((line) => (
                <li key={line.id}>
                  <Speaker characters={characters} id={line.characterId} />
                  <span className="script-line-who">
                    {nameOf(characters, line.characterId)}
                    {(line.tone || line.offscreen) && ` · ${line.tone || '画外音'}`}
                  </span>
                  <span className="script-line-text">“{lineText(source, line)}”</span>
                </li>
              ))}
            </ul>
          )}
          {canEdit && (
            <div className="script-shot-actions">
              <Button size="small" icon={Pencil} onClick={() => actions.edit(shot.id)}>
                改写
              </Button>
              <Button size="small" icon={Split} onClick={() => actions.split(shot.id)}>
                拆开…
              </Button>
              <Button
                size="small"
                icon={Merge}
                disabled={isLastInScene}
                onClick={() => actions.run([{ type: 'merge_shot', shotId: shot.id }])}
              >
                和下一个合并
              </Button>
              <Button size="small" icon={Trash2} onClick={() => actions.remove(shot.id)}>
                删除
              </Button>
              <Menu
                align="end"
                trigger={
                  <button
                    type="button"
                    className="button quiet small icon-only"
                    aria-label={`镜头 ${number} 的更多操作`}
                  >
                    <Ellipsis size={15} aria-hidden />
                  </button>
                }
              >
                {!isFirst && (
                  <MenuItem
                    icon={ArrowUp}
                    note="Alt + ↑"
                    onSelect={() => actions.moveBy(shot.id, -1)}
                  >
                    往前挪
                  </MenuItem>
                )}
                {!isLast && (
                  <MenuItem
                    icon={ArrowDown}
                    note="Alt + ↓"
                    onSelect={() => actions.moveBy(shot.id, 1)}
                  >
                    往后挪
                  </MenuItem>
                )}
                {!isFirstInScene && (
                  <MenuItem
                    icon={CornerDownRight}
                    onSelect={() => actions.run([{ type: 'split_scene', shotId: shot.id }])}
                  >
                    从这个镜头起另成一场
                  </MenuItem>
                )}
              </Menu>
            </div>
          )}
        </div>
      )}
      <div className="script-shot-side">
        {tooLong && <Badge tone="warn">念不完</Badge>}
        {!tooLong && flagged && <Badge tone="warn">要看一眼</Badge>}
        {joined && (
          <span className="script-joined">
            <Link2 size={12} aria-hidden />和 {joined} 合成一段
          </span>
        )}
        {!readOnly && !editor && (
          // 键盘用“往前挪”“往后挪”，这里只给鼠标用。
          <span
            className="script-grip"
            draggable
            aria-hidden="true"
            title="拖动换位置"
            onDragStart={(event) => actions.dragStart(event, shot.id)}
          >
            <GripVertical size={16} />
          </span>
        )}
      </div>
    </li>
  );
});

function QuickSize({
  shot,
  label,
  actions,
}: {
  shot: DraftShot;
  label: string;
  actions: ShotActions;
}) {
  return (
    <Menu
      trigger={
        <button type="button" className="script-chip" aria-label={`景别：${label}`}>
          {label}
        </button>
      }
    >
      {SHOT_SIZES.map((size) => (
        <MenuItem
          key={size}
          note={size === shot.size ? '现在' : undefined}
          onSelect={() => {
            if (size === shot.size) return;
            actions.run([{ type: 'edit_shot', shotId: shot.id, changes: { size } }]);
          }}
        >
          {SHOT_SIZE_LABELS[size]}
        </MenuItem>
      ))}
    </Menu>
  );
}

function QuickDuration({ shot, actions }: { shot: DraftShot; actions: ShotActions }) {
  const suggested = actions.suggest(shot.id);
  const options = [...new Set([...DURATIONS, suggested])].sort((a, b) => a - b);
  const label = `${seconds(shot.durationMs)} 秒`;
  return (
    <Menu
      trigger={
        <button type="button" className="script-chip plain" aria-label={`时长：${label}`}>
          {label}
        </button>
      }
    >
      {options.map((durationMs) => (
        <MenuItem
          key={durationMs}
          note={
            durationMs === shot.durationMs ? '现在' : durationMs === suggested ? '建议' : undefined
          }
          onSelect={() => {
            if (durationMs === shot.durationMs) return;
            actions.run([{ type: 'edit_shot', shotId: shot.id, changes: { durationMs } }]);
          }}
        >
          {seconds(durationMs)} 秒
        </MenuItem>
      ))}
    </Menu>
  );
}

export const nameOf = (characters: readonly DraftCharacter[], id: string | null) =>
  characters.find((character) => character.id === id)?.name ?? '不知道是谁';

/** 角色名字的最后一个字，加上他的颜色。旁边写着名字，所以不念。 */
export function Speaker({
  characters,
  id,
  large = false,
}: {
  characters: readonly DraftCharacter[];
  id: string | null;
  large?: boolean;
}) {
  const index = characters.findIndex((character) => character.id === id);
  const character = characters[index];
  return (
    <span
      className={classes('script-avatar', large && 'large', !character && 'unknown')}
      style={character && markStyle(index * 3 + 3)}
      aria-hidden="true"
    >
      {character ? [...character.name].at(-1) : '?'}
    </span>
  );
}
