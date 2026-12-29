import {
  type BreakdownContent,
  type BreakdownOperation,
  CAMERA_MOVE_LABELS,
  CAMERA_MOVES,
  type DraftShot,
  LINE_TONE_MAX_LENGTH,
  lineText,
  type ScriptSource,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_SIZE_LABELS,
  SHOT_SIZES,
  shotsOf,
} from '@green-fruit/shared';
import { ArrowDown, ArrowUp, MessageSquareX } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Problem } from '../Problems.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { Checkbox, TextArea, TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import {
  type Clash,
  changeLine,
  changeShot,
  findClashes,
  isDurationValid,
  type ShotEdits,
  shownLine,
  shownShot,
  toOperations,
} from './shot-edits.ts';

/** 正在改写的镜头填了什么。放在页面上，因为镜头挪到别的场时表单会重新建一遍。 */
export interface ShotDraft {
  edits: ShotEdits;
  /** 改好了会做什么。镜头在别处没了时，靠它写出主人填过的内容。 */
  operations: BreakdownOperation[];
  /** 有没有还没点“改好了”的内容。 */
  dirty: boolean;
}

/** 在卡片里改写一个镜头：画面、出场的人和台词。台词的文字取自原文，不能改。 */
export function ShotForm({
  shot,
  content,
  source,
  lineId,
  draft,
  onDraft,
  isBlocked,
  onRun,
  onClose,
}: {
  shot: DraftShot;
  content: BreakdownContent;
  source: ScriptSource;
  /** 打开时直接移到这句台词。 */
  lineId: string | undefined;
  /** 接着上次填的。 */
  draft: ShotEdits;
  onDraft: (draft: ShotDraft) => void;
  /** 前面有没存上的修改，暂时不能接着改。 */
  isBlocked: boolean;
  /** 做不了时返回原因，表单留着。 */
  onRun: (operations: BreakdownOperation[]) => string | null;
  onClose: () => void;
}) {
  const [edits, setEdits] = useState(draft);
  const [problem, setProblem] = useState('');
  const root = useRef<HTMLFormElement>(null);
  const form = shownShot(shot, edits);
  const update = (next: ShotEdits) => {
    setProblem('');
    setEdits(next);
  };
  const set = (change: Parameters<typeof changeShot>[2]) => update(changeShot(shot, edits, change));
  const operations = toOperations(content, shot, edits);
  const clashes = findClashes(source, content, shot, edits);
  const isValid = isDurationValid(edits);
  const dirty = operations.length > 0 || clashes.length > 0 || !isValid;
  // biome-ignore lint/correctness/useExhaustiveDependencies: operations 由另外几个算出来
  useEffect(() => onDraft({ edits, operations, dirty }), [edits, shot, content, dirty, onDraft]);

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

  // 前面的存上了，“还没有存上”就不再对。
  useEffect(() => {
    if (!isBlocked) setProblem('');
  }, [isBlocked]);

  /** 存下改过的，再做 more。没做成时写明原因，不关表单。 */
  function save(...more: BreakdownOperation[]) {
    if (!isValid) return setProblem('时长请填写秒数，最多一位小数，例如 4 或 4.5');
    if (clashes.length > 0) return setProblem('上面有写得不一样的地方，请先选用哪一个');
    const wanted = [...operations, ...more];
    const failure = wanted.length > 0 ? onRun(wanted) : null;
    if (failure) setProblem(failure);
    else onClose();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    save();
  }
  const shots = shotsOf(content);
  const index = shots.indexOf(shot);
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
          onChange={(duration) => set({ duration })}
          inputMode="decimal"
          aria-invalid={!isValid}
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
        const edited = shownLine(line, edits);
        const change = (part: Parameters<typeof changeLine>[2]) =>
          update(changeLine(line, edits, part));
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
                          save({ type: 'move_line', lineId: line.id, shotId: target.id })
                        }
                      />
                    ),
                )}
                <IconButton
                  size="small"
                  icon={MessageSquareX}
                  label={`不当台词：“${text}”`}
                  onClick={() => save({ type: 'remove_line', lineId: line.id })}
                />
              </div>
            </div>
          </fieldset>
        );
      })}
      {clashes.length > 0 && <Clashes clashes={clashes} onChoose={update} />}
      <Problem text={problem} />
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

/** 改写的时候，同一个地方在别处也改过。两边的都写出来，由主人选，不悄悄盖掉哪一个。 */
function Clashes({
  clashes,
  onChoose,
}: {
  clashes: readonly Clash[];
  onChoose: (edits: ShotEdits) => void;
}) {
  return (
    <Notice tone="warning" role="alert">
      <p>你改写的时候，这里在别处也改过。用哪一个？</p>
      <ul className="script-clashes">
        {clashes.map(({ key, label, mine, theirs, keepMine, takeTheirs }) => (
          <li key={key}>
            <p>
              <strong>{label}</strong>
            </p>
            <p>你写的：{mine}</p>
            <p>{theirs === null ? '现在已经没有这一句了' : `现在的：${theirs}`}</p>
            <div className="actions">
              {theirs !== null && (
                <Button size="small" onClick={() => onChoose(keepMine())}>
                  用我写的
                </Button>
              )}
              <Button size="small" onClick={() => onChoose(takeTheirs())}>
                {theirs === null ? '不改这一句了' : '用现在的'}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Notice>
  );
}
