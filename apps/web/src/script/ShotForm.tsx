import {
  type BreakdownContent,
  type BreakdownOperation,
  CAMERA_MOVE_LABELS,
  CAMERA_MOVES,
  type CameraMove,
  type DraftLine,
  type DraftShot,
  LINE_TONE_MAX_LENGTH,
  lineText,
  type ScriptSource,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_DURATION_MAX_MS,
  SHOT_SIZE_LABELS,
  SHOT_SIZES,
  type ShotSize,
  seconds,
  shotsOf,
} from '@green-fruit/shared';
import { ArrowDown, ArrowUp, MessageSquareX } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Button, IconButton } from '../ui/Button.tsx';
import { Checkbox, TextArea, TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { useUnsaved } from '../unsaved.tsx';

type LineForm = Pick<DraftLine, 'characterId' | 'tone' | 'offscreen'>;
interface Form {
  action: string;
  size: ShotSize | '';
  cameraMove: CameraMove | '';
  duration: string;
  cast: string[];
  lines: Record<string, LineForm>;
}

const toForm = (shot: DraftShot): Form => ({
  action: shot.action,
  size: shot.size ?? '',
  cameraMove: shot.cameraMove ?? '',
  duration: seconds(shot.durationMs),
  cast: shot.cast,
  lines: Object.fromEntries(
    shot.lines.map(({ id, characterId, tone, offscreen }) => [
      id,
      { characterId, tone, offscreen },
    ]),
  ),
});

/** 秒换算成毫秒，最多一位小数。填得不对时返回 null。 */
function parseSeconds(text: string): number | null {
  if (!/^\d{1,3}(\.\d)?$/.test(text.trim())) return null;
  const value = Math.round(Number(text) * 10) * 100;
  return value >= 100 && value <= SHOT_DURATION_MAX_MS ? value : null;
}

/** 只列出改过的，一起算一步。 */
function toOperations(shot: DraftShot, form: Form, durationMs: number): BreakdownOperation[] {
  const next = {
    action: form.action.trim(),
    size: form.size || null,
    cameraMove: form.cameraMove || null,
    durationMs,
  };
  const changes = {
    ...(next.action !== shot.action ? { action: next.action } : {}),
    ...(next.size !== shot.size ? { size: next.size } : {}),
    ...(next.cameraMove !== shot.cameraMove ? { cameraMove: next.cameraMove } : {}),
    ...(next.durationMs !== shot.durationMs ? { durationMs: next.durationMs } : {}),
    ...(form.cast.join() !== shot.cast.join() ? { cast: form.cast } : {}),
  };
  const lines = shot.lines.flatMap((line): BreakdownOperation[] => {
    const edited = form.lines[line.id];
    if (!edited) return [];
    const tone = edited.tone.trim();
    const own = {
      ...(edited.characterId !== line.characterId ? { characterId: edited.characterId } : {}),
      ...(tone !== line.tone ? { tone } : {}),
      ...(edited.offscreen !== line.offscreen ? { offscreen: edited.offscreen } : {}),
    };
    return Object.keys(own).length > 0
      ? [{ type: 'edit_line', lineId: line.id, changes: own }]
      : [];
  });
  return [
    ...(Object.keys(changes).length > 0
      ? [{ type: 'edit_shot' as const, shotId: shot.id, changes }]
      : []),
    ...lines,
  ];
}

/** 在卡片里改写一个镜头：画面、出场的人和台词。台词的文字取自原文，不能改。 */
export function ShotForm({
  shot,
  content,
  source,
  lineId,
  onRun,
  onClose,
}: {
  shot: DraftShot;
  content: BreakdownContent;
  source: ScriptSource;
  /** 打开时直接移到这句台词。 */
  lineId: string | undefined;
  onRun: (operations: BreakdownOperation[]) => boolean;
  onClose: () => void;
}) {
  const [form, setForm] = useState(() => toForm(shot));
  const [problem, setProblem] = useState('');
  const root = useRef<HTMLFormElement>(null);
  const set = (change: Partial<Form>) => setForm({ ...form, ...change });
  const durationMs = parseSeconds(form.duration);
  const operations = toOperations(shot, form, durationMs ?? shot.durationMs);
  const dirty = operations.length > 0 || durationMs === null;
  useUnsaved(dirty);

  useEffect(() => {
    if (lineId) {
      root.current?.querySelector<HTMLElement>(`[data-line="${lineId}"] button`)?.focus();
      return;
    }
    // 光标放在最后，接着写。
    const action = root.current?.querySelector('textarea');
    action?.focus();
    action?.setSelectionRange(action.value.length, action.value.length);
  }, [lineId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (durationMs === null) {
      setProblem('时长请填写秒数，最多一位小数，例如 4 或 4.5');
      return;
    }
    if (operations.length === 0 || onRun(operations)) onClose();
  }
  const shots = shotsOf(content);
  const index = shots.indexOf(shot);
  /** 先存下表单里改过的，再做这一步，不然会丢。 */
  const also = (operation: BreakdownOperation) => {
    if (onRun([...operations, operation])) onClose();
  };
  const people = content.characters.map(({ id, name }) => ({ value: id, label: name }));

  return (
    <form
      className="script-form"
      ref={root}
      onSubmit={submit}
      aria-label={`改写镜头 ${index + 1}`}
      onKeyDown={(event) => {
        // 改了一半时不关，免得误按就丢了。
        if (event.key === 'Escape' && !event.defaultPrevented && !dirty) onClose();
      }}
    >
      <TextArea
        label="动作"
        value={form.action}
        onChange={(action) => set({ action })}
        maxLength={SHOT_ACTION_MAX_LENGTH}
        hint="看得见的画面和动作，写清楚是谁"
      />
      <div className="script-form-row">
        <Select
          label="景别"
          value={form.size}
          options={[
            { value: '', label: '不指定' },
            ...SHOT_SIZES.map((size) => ({ value: size, label: SHOT_SIZE_LABELS[size] })),
          ]}
          onChange={(size) => set({ size })}
        />
        <Select
          label="运镜"
          value={form.cameraMove}
          options={[
            { value: '', label: '不指定' },
            ...CAMERA_MOVES.map((move) => ({ value: move, label: CAMERA_MOVE_LABELS[move] })),
          ]}
          onChange={(cameraMove) => set({ cameraMove })}
        />
        <TextField
          label="时长（秒）"
          value={form.duration}
          onChange={(duration) => {
            setProblem('');
            set({ duration });
          }}
          inputMode="decimal"
          aria-invalid={problem !== ''}
        />
      </div>
      {content.characters.length > 0 && (
        <fieldset className="field">
          <legend>画面里的人</legend>
          <div className="script-cast">
            {content.characters.map(({ id, name }) => (
              <Checkbox
                key={id}
                checked={form.cast.includes(id)}
                onChange={(checked) =>
                  set({
                    cast: checked ? [...form.cast, id] : form.cast.filter((one) => one !== id),
                  })
                }
              >
                {name}
              </Checkbox>
            ))}
          </div>
        </fieldset>
      )}
      {shot.lines.map((line) => {
        const edited = form.lines[line.id] ?? line;
        const change = (part: Partial<LineForm>) =>
          set({ lines: { ...form.lines, [line.id]: { ...edited, ...part } } });
        const text = lineText(source, line);
        return (
          <fieldset key={line.id} className="script-form-line" data-line={line.id}>
            <legend>“{text}”</legend>
            <div className="script-form-row">
              <Select
                label="谁说的"
                value={edited.characterId ?? ''}
                options={[{ value: '', label: '还不知道' }, ...people]}
                onChange={(id) => change({ characterId: id || null })}
              />
              <TextField
                label="语气"
                value={edited.tone}
                onChange={(tone) => change({ tone })}
                maxLength={LINE_TONE_MAX_LENGTH}
              />
            </div>
            <div className="script-line-options">
              <Checkbox checked={edited.offscreen} onChange={(offscreen) => change({ offscreen })}>
                画外音或心声
              </Checkbox>
              <div className="script-line-buttons">
                {[
                  { target: shots[index - 1], label: '移到前一个镜头', icon: ArrowUp },
                  { target: shots[index + 1], label: '移到后一个镜头', icon: ArrowDown },
                ].map(
                  ({ target, label, icon }) =>
                    target && (
                      <IconButton
                        key={label}
                        size="small"
                        icon={icon}
                        label={`${label}：“${text}”`}
                        onClick={() =>
                          also({ type: 'move_line', lineId: line.id, shotId: target.id })
                        }
                      />
                    ),
                )}
                <IconButton
                  size="small"
                  icon={MessageSquareX}
                  label={`不当台词：“${text}”`}
                  onClick={() => also({ type: 'remove_line', lineId: line.id })}
                />
              </div>
            </div>
          </fieldset>
        );
      })}
      {problem && (
        <Notice tone="error">
          <p>{problem}</p>
        </Notice>
      )}
      <div className="actions">
        <Button type="submit" variant="primary" size="small">
          改好了
        </Button>
        <Button size="small" variant="quiet" onClick={onClose}>
          取消
        </Button>
        {shot.lines.length > 0 && (
          <span className="muted">台词的文字取自原文，确认之后才能改。</span>
        )}
      </div>
    </form>
  );
}
