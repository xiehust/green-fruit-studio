import {
  type BreakdownContent,
  type BreakdownOperation,
  DRAFT_PROPS_MAX,
  type DraftCharacter,
  EPISODE_TITLE_MAX_LENGTH,
  type KnownSettings,
  lineText,
  locationsOf,
  matchKnown,
  SCENE_SETTING_LABELS,
  SCENE_SETTINGS,
  SCENE_TIME_MAX_LENGTH,
  type SceneSetting,
  type ScriptSource,
  SETTING_NAME_MAX_LENGTH,
  shotsOf,
} from '@green-fruit/shared';
import { X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { TextField } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { useUnsaved } from '../unsaved.tsx';
import { Clashes } from './Clashes.tsx';
import {
  change,
  changedOf,
  type Edit,
  type Edits,
  findClashesIn,
  shownOf,
  showText,
} from './edits.ts';
import { temporaryName } from './lost.ts';
import { splitPlaces } from './splits.ts';

/** 打开着的对话框，以及它说的是哪一个。 */
export type OpenDialog =
  | { kind: 'title' }
  | { kind: 'split'; shotId: string }
  | { kind: 'scene'; sceneId: string }
  | { kind: 'character'; characterId: string | null }
  | { kind: 'locations' }
  | { kind: 'props' }
  | { kind: 'line'; paragraph: number; shotId: string };

interface Props {
  content: BreakdownContent;
  source: ScriptSource;
  known: KnownSettings;
  /** 做不了时返回原因，对话框留着，填的内容还在。 */
  onRun: (operations: BreakdownOperation[]) => string | null;
  /** 前面有没存上的修改时，再存一次。它的提示被对话框挡住了，所以这里也要能点。 */
  onResend: (() => Promise<boolean>) | null;
  onClose: () => void;
  /** 有没有填了还没存的内容。 */
  onDirty: (dirty: boolean) => void;
}

const DISCARD = {
  title: '不改了？',
  body: '填写的内容还没有保存，关掉就没有了。',
  confirm: '不要了',
  cancel: '接着填',
  danger: true,
};

export function ScriptDialog({
  dialog,
  onClose,
  ...props
}: Omit<Props, 'onDirty'> & { dialog: OpenDialog | null }) {
  const ask = useConfirm();
  const [dirty, setDirty] = useState(false);
  useUnsaved(dirty);
  const titles: Record<OpenDialog['kind'], string> = {
    title: '这一集的标题',
    split: '从哪里拆开？',
    scene: '改地点和时间',
    character: dialog?.kind === 'character' && dialog.characterId ? '改角色' : '加角色',
    locations: '改地点名称',
    props: '改道具',
    line: '标出台词',
  };
  return (
    <Modal
      open={dialog !== null}
      onClose={() => {
        // 误按 Esc 或者点到外面时，先问一句。
        if (!dirty) onClose();
        else void ask(DISCARD).then((confirmed) => confirmed && onClose());
      }}
      title={dialog ? titles[dialog.kind] : ''}
      wide={dialog?.kind === 'split' || dialog?.kind === 'line'}
    >
      {dialog && <Body dialog={dialog} {...props} onClose={onClose} onDirty={setDirty} />}
    </Modal>
  );
}

function Body({ dialog, ...props }: Props & { dialog: OpenDialog }) {
  switch (dialog.kind) {
    case 'title':
      return <TitleForm {...props} />;
    case 'split':
      return <SplitForm {...props} shotId={dialog.shotId} />;
    case 'scene':
      return <SceneForm {...props} sceneId={dialog.sceneId} />;
    case 'character':
      return <CharacterForm {...props} characterId={dialog.characterId} />;
    case 'locations':
      return <LocationsForm {...props} />;
    case 'props':
      return <PropsForm {...props} />;
    case 'line':
      return <LineForm {...props} paragraph={dialog.paragraph} shotId={dialog.shotId} />;
  }
}

/** 做一步，做成了才关掉对话框。 */
function useAttempt({ onRun, onClose }: Pick<Props, 'onRun' | 'onClose'>) {
  const [problem, setProblem] = useState('');
  const attempt = (operations: BreakdownOperation[]) => {
    const failure = operations.length > 0 ? onRun(operations) : null;
    setProblem(failure ?? '');
    if (!failure) onClose();
  };
  return { problem, setProblem, attempt };
}

/** 没有做成的原因。前面的修改没存上时，可以在这里再存一次。 */
function Failure({
  problem,
  onResend,
  onSolved,
}: { problem: string; onSolved: () => void } & Pick<Props, 'onResend'>) {
  return (
    <>
      <Problem text={problem} />
      {problem && onResend && (
        <div className="actions">
          <Button
            size="small"
            onClick={() => void onResend().then((isSaved) => isSaved && onSolved())}
          >
            再保存一次
          </Button>
        </div>
      )}
    </>
  );
}

/** 要改的已经不在了：写的内容列出来，不能悄悄变成别的操作。 */
function Gone({
  what,
  written,
  onClose,
  onDirty,
}: { what: string; written: readonly string[] } & Pick<Props, 'onClose' | 'onDirty'>) {
  const isWritten = written.length > 0;
  useEffect(() => {
    onDirty(isWritten);
    return () => onDirty(false);
  }, [isWritten, onDirty]);
  return (
    <div className="modal-body">
      <Notice tone="warning" role="alert">
        <p>
          {what}在别处删掉了，不能再改。{isWritten && '你写的内容没有存上：'}
        </p>
        {isWritten && (
          <ul>
            {written.map((one) => (
              <li key={one}>{one}</li>
            ))}
          </ul>
        )}
      </Notice>
      <div className="dialog-actions">
        <Button unlocked onClick={onClose}>
          知道了
        </Button>
      </div>
    </div>
  );
}

/**
 * 对话框里填的内容。live 是最新的：没碰过的字段跟着它走，也不会写回去；碰过的字段在别处也变了时，
 * 由主人选。live 为 null 表示要改的已经不在了。
 */
function useEdits<V extends object>(
  live: V | null,
  labels: (key: keyof V & string) => string,
  show: (key: keyof V & string, value: unknown) => string = (_, value) => showText(value),
) {
  const [edits, setEdits] = useState<Edits<V>>({});
  const written = Object.entries(edits).map(([key, edit]) => {
    const { to } = edit as Edit<unknown>;
    return `${labels(key as keyof V & string)}：${show(key as keyof V & string, to)}`;
  });
  const changed: Partial<V> = live ? changedOf(live, edits) : {};
  const found = findClashesIn(live, edits, { label: labels, show, save: (next) => next });
  return {
    values: live && shownOf(live, edits),
    changed,
    written,
    set: (next: Partial<V>) => live && setEdits(change(live, edits, next)),
    clashes: <Clashes clashes={found} onChoose={setEdits} />,
    hasClash: found.length > 0,
  };
}

/** 填完一起算一步。 */
function DialogForm({
  submit,
  disabled = false,
  operations,
  check,
  onRun,
  onResend,
  onClose,
  onDirty,
  edits,
  children,
}: Pick<Props, 'onRun' | 'onResend' | 'onClose' | 'onDirty'> & {
  /** 用 useEdits 填的，两边都改了时要先选。 */
  edits?: { clashes: ReactNode; hasClash: boolean };
  submit: string;
  disabled?: boolean;
  operations: BreakdownOperation[];
  /** 填得不对的原因。 */
  check?: () => string;
  children: ReactNode;
}) {
  const { problem, setProblem, attempt } = useAttempt({ onRun, onClose });
  const hasClash = edits?.hasClash ?? false;
  const dirty = operations.length > 0 || hasClash;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const wrong = hasClash ? '上面有写得不一样的地方，请先选用哪一个' : check?.();
        if (wrong) setProblem(wrong);
        else attempt(operations);
      }}
    >
      {children}
      {edits?.clashes}
      <Failure problem={problem} onResend={onResend} onSolved={() => setProblem('')} />
      <div className="dialog-actions">
        <Button unlocked onClick={onClose}>
          取消
        </Button>
        <Button type="submit" variant="primary" disabled={disabled}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

function TitleForm({ content, ...props }: Props) {
  const edits = useEdits({ title: content.title }, () => '标题');
  const { title } = edits.changed;
  return (
    <DialogForm
      submit="改好了"
      {...props}
      edits={edits}
      operations={title === undefined ? [] : [{ type: 'edit_title', title: title.trim() }]}
    >
      <TextField
        label="标题"
        value={edits.values?.title ?? ''}
        onChange={(next) => edits.set({ title: next })}
        maxLength={EPISODE_TITLE_MAX_LENGTH}
        hint="确认之后就是这一集的标题，可以留空"
      />
    </DialogForm>
  );
}

function SplitForm({
  content,
  source,
  shotId,
  onRun,
  onResend,
  onClose,
  onDirty,
}: Props & { shotId: string }) {
  const { problem, setProblem, attempt } = useAttempt({ onRun, onClose });
  const shots = shotsOf(content);
  const shot = shots.find((one) => one.id === shotId);
  if (!shot) return <Gone what="这个镜头" written={[]} onClose={onClose} onDirty={onDirty} />;
  const places = splitPlaces(source, shot);
  if (places.length === 0) {
    return (
      <div className="modal-body">
        <p>这个镜头只对应一小句原文，没有地方可以拆开。</p>
        <div className="dialog-actions">
          <Button unlocked onClick={onClose}>
            知道了
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="modal-body">
      <p className="muted">
        选第二个镜头从哪一句开始。它前面的留在镜头 {shots.indexOf(shot) + 1}。
      </p>
      <ul className="script-split">
        {places.map(({ paragraph, at, text }) => {
          // 从一句台词的中间开始时，写明是谁在说。
          const line = shot.lines.find(
            (one) => one.paragraph === paragraph && one.start < at && at < one.end,
          );
          const speaker = content.characters.find((one) => one.id === line?.characterId)?.name;
          return (
            <li key={`${paragraph}:${at}`}>
              <button
                type="button"
                onClick={() => attempt([{ type: 'split_shot', shotId, paragraph, at }])}
              >
                {speaker && <span className="muted">{speaker}：……</span>}
                {text}
              </button>
            </li>
          );
        })}
      </ul>
      <Failure problem={problem} onResend={onResend} onSolved={() => setProblem('')} />
    </div>
  );
}

interface SceneValues {
  location: string;
  time: string;
  setting: SceneSetting | '';
}
const SCENE_LABELS: Record<keyof SceneValues, string> = {
  location: '地点',
  time: '时间和光线',
  setting: '内景还是外景',
};

function SceneForm({ content, known, sceneId, ...props }: Props & { sceneId: string }) {
  const scene = content.scenes.find((one) => one.id === sceneId);
  const edits = useEdits<SceneValues>(
    scene ? { location: scene.location, time: scene.time, setting: scene.setting ?? '' } : null,
    (key) => SCENE_LABELS[key],
    (key, value) =>
      key === 'setting'
        ? (SCENE_SETTING_LABELS[value as SceneSetting] ?? '不指定')
        : showText(value),
  );
  if (!edits.values) return <Gone what="这一场" written={edits.written} {...props} />;
  const { location, time, setting } = edits.values;
  const setLocation = (next: string) => edits.set({ location: next });
  const places = [
    ...new Set([...locationsOf(content), ...known.locations.map((one) => one.name)]),
  ].filter((name) => name !== location);
  const { changed } = edits;
  const changes = {
    ...(changed.location !== undefined ? { location: changed.location.trim() } : {}),
    ...(changed.time !== undefined ? { time: changed.time.trim() } : {}),
    ...(changed.setting !== undefined ? { setting: changed.setting || null } : {}),
  };
  return (
    <DialogForm
      submit="改好了"
      {...props}
      edits={edits}
      operations={Object.keys(changes).length > 0 ? [{ type: 'edit_scene', sceneId, changes }] : []}
    >
      <TextField
        label="地点"
        value={location}
        onChange={setLocation}
        maxLength={SETTING_NAME_MAX_LENGTH}
        required
        hint="同名的就是同一个地点。只改这一场；全部一起改名，在“识别到的”里改"
      />
      {places.length > 0 && (
        <div className="script-choices">
          <span className="muted">也可以选：</span>
          {places.slice(0, 8).map((name) => (
            <Button key={name} size="small" onClick={() => setLocation(name)}>
              {name}
            </Button>
          ))}
        </div>
      )}
      <TextField
        label="时间和光线"
        value={time}
        onChange={(next) => edits.set({ time: next })}
        maxLength={SCENE_TIME_MAX_LENGTH}
        placeholder="例如：雨夜，站灯昏黄"
      />
      <Select
        label="内景还是外景"
        value={setting}
        options={[
          { value: '', label: '不指定' },
          ...SCENE_SETTINGS.map((one) => ({ value: one, label: SCENE_SETTING_LABELS[one] })),
        ]}
        onChange={(next) => edits.set({ setting: next })}
      />
    </DialogForm>
  );
}

function CharacterForm({
  content,
  known,
  characterId,
  ...props
}: Props & { characterId: string | null }) {
  const { problem, setProblem, attempt } = useAttempt(props);
  const character = content.characters.find((one) => one.id === characterId);
  const [alias, setAlias] = useState('');
  const [mergeInto, setMergeInto] = useState('');
  const match = character && matchKnown(known, character)[0];
  const looks = match?.looks.filter((look) => !look.disabled) ?? [];
  const others = content.characters.filter((one) => one.id !== characterId);
  const form = useEdits(
    characterId === null
      ? { name: '', lookId: '' }
      : character
        ? { name: character.name, lookId: character.lookId ?? '' }
        : null,
    (key) => (key === 'name' ? '称呼' : '穿哪一套'),
    (key, value) =>
      key === 'name'
        ? showText(value)
        : (known.characters.flatMap((one) => one.looks).find((look) => look.id === value)?.name ??
          '自动'),
  );
  if (!form.values) {
    const written = [...form.written, ...(alias.trim() ? [`加一个别名：${alias.trim()}`] : [])];
    return <Gone what="这个角色" written={written} {...props} />;
  }
  const { name, lookId } = form.values;
  const { changed } = form;

  const edits: BreakdownOperation[] = character
    ? [
        ...(changed.name !== undefined
          ? [{ type: 'rename_character' as const, characterId: character.id, name: name.trim() }]
          : []),
        ...(alias.trim()
          ? [{ type: 'add_alias' as const, characterId: character.id, alias: alias.trim() }]
          : []),
        ...(changed.lookId !== undefined
          ? [{ type: 'choose_look' as const, characterId: character.id, lookId: lookId || null }]
          : []),
      ]
    : name.trim()
      ? [{ type: 'add_character', name: name.trim() }]
      : [];
  /** 合并之后这个角色就没有了，别的都不用填。 */
  const isMerging = character !== undefined && mergeInto !== '';
  const operations: BreakdownOperation[] = isMerging
    ? [{ type: 'merge_characters', from: character.id, into: mergeInto }]
    : edits;
  return (
    <DialogForm
      submit={character ? '改好了' : '加上'}
      disabled={!isMerging && name.trim() === ''}
      {...props}
      // 合并时别的都不写，也就不用选。
      {...(isMerging ? {} : { edits: form })}
      operations={operations}
    >
      <TextField
        label="称呼"
        value={name}
        onChange={(next) => form.set({ name: next })}
        maxLength={SETTING_NAME_MAX_LENGTH}
        required
        disabled={isMerging}
        hint={character && '各个镜头的动作里写到的称呼会一起改'}
      />
      {character && !isMerging && (
        <Aliases
          character={character}
          // 填了一半的一起存下，不会丢。
          onSeparate={(one) =>
            form.hasClash
              ? setProblem('下面有写得不一样的地方，请先选用哪一个')
              : attempt([
                  ...edits,
                  { type: 'separate_alias', characterId: character.id, alias: one },
                ])
          }
        />
      )}
      {character && (
        <TextField
          label="加一个别名"
          value={alias}
          onChange={setAlias}
          maxLength={SETTING_NAME_MAX_LENGTH}
          disabled={isMerging}
          hint="原文里对同一个人的别的叫法"
        />
      )}
      {looks.length > 1 && !isMerging && (
        <Select
          label="穿哪一套"
          value={lookId}
          options={[
            { value: '', label: `自动（${looks[0]?.name ?? ''}）` },
            ...looks.map((look) => ({ value: look.id, label: look.name })),
          ]}
          onChange={(next) => form.set({ lookId: next })}
        />
      )}
      {character && others.length > 0 && (
        <Select
          label="其实和另一个角色是同一个人"
          value={mergeInto}
          options={[
            { value: '', label: '不是，单独一个人' },
            ...others.map((one) => ({ value: one.id, label: `就是${one.name}` })),
          ]}
          onChange={setMergeInto}
          hint={
            isMerging &&
            `“${character.name}”会记成别名，台词和出场都归过去。${edits.length > 0 ? '上面改的不会保存，要改就先存好，再来合并' : ''}`
          }
        />
      )}
      {character && (
        <div>
          <Button
            variant="danger"
            size="small"
            onClick={() => attempt([{ type: 'remove_character', characterId: character.id }])}
          >
            删除这个角色
          </Button>
        </div>
      )}
      <Failure problem={problem} onResend={props.onResend} onSolved={() => setProblem('')} />
    </DialogForm>
  );
}

function Aliases({
  character,
  onSeparate,
}: {
  character: DraftCharacter;
  onSeparate: (alias: string) => void;
}) {
  if (character.aliases.length === 0) return null;
  return (
    <div className="field">
      <span className="field-label">别名</span>
      <ul className="script-aliases">
        {character.aliases.map(({ name, confirmed }) => (
          <li key={name}>
            <span>
              {name}
              {!confirmed && <span className="muted">（还没确认）</span>}
            </span>
            <Button size="small" variant="quiet" icon={X} onClick={() => onSeparate(name)}>
              不是同一个人
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function LocationsForm({ content, ...props }: Props) {
  const locations = locationsOf(content);
  // 每个地点一个字段，名称就是它自己。
  const edits = useEdits<Record<string, string>>(
    Object.fromEntries(locations.map((name) => [name, name])),
    (name) => `“${name}”的名称`,
  );
  const names = edits.values ?? {};
  const renamed = Object.keys(edits.changed);
  return (
    <DialogForm
      submit="改好了"
      disabled={renamed.some((from) => (names[from] ?? '').trim() === '')}
      {...props}
      edits={edits}
      operations={
        // 先换成不会重名的临时名字，两个地点互换名称时才不会合到一起。
        renamed.length < 2
          ? renamed.map((from) => rename(from, names[from]))
          : [
              ...renamed.map((from, index) => rename(from, temporaryName(index))),
              ...renamed.map((from, index) => rename(temporaryName(index), names[from])),
            ]
      }
    >
      <p className="muted">用到它的每一场都会一起改。改成同一个名称，就合成一个地点。</p>
      {locations.map((from) => (
        <TextField
          key={from}
          label={from}
          value={names[from] ?? ''}
          onChange={(name) => edits.set({ [from]: name })}
          maxLength={SETTING_NAME_MAX_LENGTH}
          required
        />
      ))}
    </DialogForm>
  );
}
const rename = (from: string, to = ''): BreakdownOperation => ({
  type: 'rename_location',
  from,
  to: to.trim(),
});

function PropsForm({ content, ...props }: Props) {
  const edits = useEdits({ text: content.props.join('、') }, () => '道具');
  const text = edits.values?.text ?? '';
  const names = [
    ...new Set(
      text
        .split(/[、，,；;\n]/)
        .map((one) => one.trim())
        .filter(Boolean),
    ),
  ];
  return (
    <DialogForm
      submit="改好了"
      {...props}
      edits={edits}
      check={() => {
        const long = names.find((one) => one.length > SETTING_NAME_MAX_LENGTH);
        if (long) {
          return `“${long.slice(0, 12)}……”有 ${long.length} 个字，每个最多 ${SETTING_NAME_MAX_LENGTH} 个字`;
        }
        const extra = names.length - DRAFT_PROPS_MAX;
        return extra > 0 ? `最多写 ${DRAFT_PROPS_MAX} 个，现在多了 ${extra} 个` : '';
      }}
      operations={
        edits.changed.text === undefined || names.join('、') === content.props.join('、')
          ? []
          : [{ type: 'edit_props', props: names }]
      }
    >
      <TextField
        label="反复出现、样子要前后一致的东西"
        value={text}
        onChange={(next) => edits.set({ text: next })}
        placeholder="例如：旧车票、透明伞"
        hint="用顿号隔开。道具现在还不能定稿，先记在拆分稿里"
      />
    </DialogForm>
  );
}

function LineForm({
  content,
  source,
  paragraph,
  shotId,
  ...props
}: Props & { paragraph: number; shotId: string }) {
  const text = source.paragraphs[paragraph - 1] ?? '';
  const [range, setRange] = useState({ start: 0, end: 0 });
  const [characterId, setCharacterId] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const shots = shotsOf(content);
  const shot = shots.find((one) => one.id === shotId);
  const words = text.slice(range.start, range.end).trim();
  const existing = shots
    .flatMap((one) => one.lines)
    .filter((line) => line.paragraph === paragraph)
    .map((line) => `“${lineText(source, line)}”`);
  if (!shot) return <Gone what="这个镜头" written={words ? [`台词：${words}`] : []} {...props} />;
  return (
    <DialogForm
      submit="这是台词"
      disabled={words === ''}
      {...props}
      operations={
        words === ''
          ? []
          : [{ type: 'add_line', shotId, paragraph, ...range, characterId: characterId || null }]
      }
    >
      <div className="field">
        <label htmlFor="line-text">在原文里选中说出来的那几个字，不带引号</label>
        <textarea
          id="line-text"
          ref={field}
          className="input"
          readOnly
          rows={3}
          value={text}
          onSelect={({ currentTarget: { selectionStart, selectionEnd } }) =>
            setRange({ start: selectionStart, end: selectionEnd })
          }
        />
        <p className="hint" aria-live="polite">
          {words ? `选中了：“${words}”` : '用鼠标拖选，或者按住 Shift 用方向键选'}
        </p>
      </div>
      {existing.length > 0 && (
        <Notice tone="info">
          <p>这一段里已经是台词的：{existing.join('、')}</p>
        </Notice>
      )}
      <Select
        label="谁说的"
        value={characterId}
        options={[
          { value: '', label: '还不知道' },
          ...content.characters.map(({ id, name }) => ({ value: id, label: name })),
        ]}
        onChange={setCharacterId}
      />
      <p className="muted">会放进镜头 {shots.indexOf(shot) + 1}。</p>
    </DialogForm>
  );
}
