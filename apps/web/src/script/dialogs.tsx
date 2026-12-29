import {
  type BreakdownContent,
  type BreakdownOperation,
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
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { Button } from '../ui/Button.tsx';
import { TextField } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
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
  onRun: (operations: BreakdownOperation[]) => boolean;
  onClose: () => void;
}

export function ScriptDialog({ dialog, ...props }: Props & { dialog: OpenDialog | null }) {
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
      onClose={props.onClose}
      title={dialog ? titles[dialog.kind] : ''}
      wide={dialog?.kind === 'split' || dialog?.kind === 'line'}
    >
      {dialog && <Body dialog={dialog} {...props} />}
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

/** 填完一起算一步。做不了时原因由页面显示，对话框也关掉，免得挡住。 */
function DialogForm({
  submit,
  disabled = false,
  operations,
  onRun,
  onClose,
  children,
}: {
  submit: string;
  disabled?: boolean;
  operations: () => BreakdownOperation[];
  onRun: Props['onRun'];
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const wanted = operations();
        if (wanted.length > 0) onRun(wanted);
        onClose();
      }}
    >
      {children}
      <div className="dialog-actions">
        <Button onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" disabled={disabled}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

function TitleForm({ content, onRun, onClose }: Props) {
  const [title, setTitle] = useState(content.title);
  return (
    <DialogForm
      submit="改好了"
      onRun={onRun}
      onClose={onClose}
      operations={() =>
        title.trim() === content.title ? [] : [{ type: 'edit_title', title: title.trim() }]
      }
    >
      <TextField
        label="标题"
        value={title}
        onChange={setTitle}
        maxLength={EPISODE_TITLE_MAX_LENGTH}
        hint="确认之后就是这一集的标题，可以留空"
      />
    </DialogForm>
  );
}

function SplitForm({ content, source, shotId, onRun, onClose }: Props & { shotId: string }) {
  const shots = shotsOf(content);
  const shot = shots.find((one) => one.id === shotId);
  if (!shot) return null;
  const places = splitPlaces(source, shot);
  if (places.length === 0) {
    return (
      <div className="modal-body">
        <p>这个镜头只对应一小句原文，没有地方可以拆开。</p>
        <div className="dialog-actions">
          <Button onClick={onClose}>知道了</Button>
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
                onClick={() => {
                  onRun([{ type: 'split_shot', shotId, paragraph, at }]);
                  onClose();
                }}
              >
                {speaker && <span className="muted">{speaker}：……</span>}
                {text}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SceneForm({ content, known, sceneId, onRun, onClose }: Props & { sceneId: string }) {
  const scene = content.scenes.find((one) => one.id === sceneId);
  const [location, setLocation] = useState(scene?.location ?? '');
  const [time, setTime] = useState(scene?.time ?? '');
  const [setting, setSetting] = useState<SceneSetting | ''>(scene?.setting ?? '');
  if (!scene) return null;
  const places = [
    ...new Set([...locationsOf(content), ...known.locations.map((one) => one.name)]),
  ].filter((name) => name !== location);
  const changes = {
    ...(location.trim() !== scene.location ? { location: location.trim() } : {}),
    ...(time.trim() !== scene.time ? { time: time.trim() } : {}),
    ...((setting || null) !== scene.setting ? { setting: setting || null } : {}),
  };
  return (
    <DialogForm
      submit="改好了"
      onRun={onRun}
      onClose={onClose}
      operations={() =>
        Object.keys(changes).length > 0 ? [{ type: 'edit_scene', sceneId, changes }] : []
      }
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
        onChange={setTime}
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
        onChange={setSetting}
      />
    </DialogForm>
  );
}

function CharacterForm({
  content,
  known,
  characterId,
  onRun,
  onClose,
}: Props & { characterId: string | null }) {
  const character = content.characters.find((one) => one.id === characterId);
  const [name, setName] = useState(character?.name ?? '');
  const [alias, setAlias] = useState('');
  const [mergeInto, setMergeInto] = useState('');
  const [lookId, setLookId] = useState(character?.lookId ?? '');
  const match = character && matchKnown(known, character)[0];
  const looks = match?.looks.filter((look) => !look.disabled) ?? [];
  const others = content.characters.filter((one) => one.id !== characterId);

  const operations = (): BreakdownOperation[] => {
    if (!character) return [{ type: 'add_character', name: name.trim() }];
    if (mergeInto) return [{ type: 'merge_characters', from: character.id, into: mergeInto }];
    return [
      ...(name.trim() !== character.name
        ? [{ type: 'rename_character' as const, characterId: character.id, name: name.trim() }]
        : []),
      ...(alias.trim()
        ? [{ type: 'add_alias' as const, characterId: character.id, alias: alias.trim() }]
        : []),
      ...((lookId || null) !== character.lookId
        ? [{ type: 'choose_look' as const, characterId: character.id, lookId: lookId || null }]
        : []),
    ];
  };
  return (
    <DialogForm
      submit={character ? '改好了' : '加上'}
      disabled={name.trim() === ''}
      onRun={onRun}
      onClose={onClose}
      operations={operations}
    >
      <TextField
        label="称呼"
        value={name}
        onChange={setName}
        maxLength={SETTING_NAME_MAX_LENGTH}
        required
        hint={character && '各个镜头的动作里写到的称呼会一起改'}
      />
      {character && (
        <Aliases
          character={character}
          onSeparate={(one) => {
            onRun([{ type: 'separate_alias', characterId: character.id, alias: one }]);
            onClose();
          }}
        />
      )}
      {character && (
        <TextField
          label="加一个别名"
          value={alias}
          onChange={setAlias}
          maxLength={SETTING_NAME_MAX_LENGTH}
          hint="原文里对同一个人的别的叫法"
        />
      )}
      {looks.length > 1 && (
        <Select
          label="穿哪一套"
          value={lookId}
          options={[
            { value: '', label: `自动（${looks[0]?.name ?? ''}）` },
            ...looks.map((look) => ({ value: look.id, label: look.name })),
          ]}
          onChange={setLookId}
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
          hint={mergeInto && `“${character.name}”会记成别名，台词和出场都归过去`}
        />
      )}
      {character && (
        <div>
          <Button
            variant="danger"
            size="small"
            onClick={() => {
              onRun([{ type: 'remove_character', characterId: character.id }]);
              onClose();
            }}
          >
            删除这个角色
          </Button>
        </div>
      )}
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

function LocationsForm({ content, onRun, onClose }: Props) {
  const locations = locationsOf(content);
  const [names, setNames] = useState<Record<string, string>>(() =>
    Object.fromEntries(locations.map((name) => [name, name])),
  );
  const renamed = locations.filter((from) => (names[from] ?? '').trim() !== from);
  return (
    <DialogForm
      submit="改好了"
      disabled={renamed.some((from) => (names[from] ?? '').trim() === '')}
      onRun={onRun}
      onClose={onClose}
      operations={() =>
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
          onChange={(name) => setNames({ ...names, [from]: name })}
          maxLength={SETTING_NAME_MAX_LENGTH}
          required
        />
      ))}
    </DialogForm>
  );
}
const temporaryName = (index: number) => `\u{e000}${index}`;
const rename = (from: string, to = ''): BreakdownOperation => ({
  type: 'rename_location',
  from,
  to: to.trim(),
});

function PropsForm({ content, onRun, onClose }: Props) {
  const [text, setText] = useState(content.props.join('、'));
  const props = [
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
      onRun={onRun}
      onClose={onClose}
      operations={() =>
        props.join('、') === content.props.join('、') ? [] : [{ type: 'edit_props', props }]
      }
    >
      <TextField
        label="反复出现、样子要前后一致的东西"
        value={text}
        onChange={setText}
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
  onRun,
  onClose,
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
  if (!shot) return null;
  return (
    <DialogForm
      submit="这是台词"
      disabled={words === ''}
      onRun={onRun}
      onClose={onClose}
      operations={() => [
        { type: 'add_line', shotId, paragraph, ...range, characterId: characterId || null },
      ]}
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
