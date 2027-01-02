import {
  BLOCKING_FACINGS,
  BLOCKING_MAX_LENGTH,
  BLOCKING_PLACES,
  type BlockingSpot,
  defaultBlocking,
  fillBlocking,
  readBlocking,
  writeBlocking,
} from '@green-fruit/shared';
import { ArrowLeft, ArrowRight, Camera, Check, RotateCcw, UserRound } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';
import { Link } from 'react-router';
import { stagePath } from '../links.ts';
import { ImageThumb } from '../MediaPlayer.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { BLOCKING_SENT, isInEnglish } from '../stage/standing.ts';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { TextArea } from '../ui/Field.tsx';
import { useLocked } from '../ui/locked.ts';
import { Notice } from '../ui/Notice.tsx';
import { useShot } from './ShotProvider.tsx';

/** 开场站位：在图上拖，或者自己写。存下来的只有文字，图是照文字画的。 */
export function BlockingFields() {
  const { shot, blocking: editor, editor: shotEditor, replacedBlocking, preview } = useShot();
  // 两人以上同场。不写站位的话，谁在哪边由模型决定，所以自动展开。
  const crowded = shotEditor.form.cast.length >= 2;
  /** 换成原来的那份之前，自己写的是什么。 */
  const [mine, setMine] = useState<string | null>(null);
  return (
    <details
      className="inspector-section"
      open={crowded || editor.changed || editor.saved.blocking !== ''}
    >
      <summary>
        {preview?.standing === 'englishOnly'
          ? '开场站位（空着就行，站位照英文的拍摄说明）'
          : '开场站位（可以留空，两人以上同场时建议填写）'}
      </summary>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        {shotEditor.form.cast.length > 0 && <Stage />}
        <p className="hint">
          要全场统一，就去<Link to={stagePath(shot.scene.id, shot.id)}>这一场的舞台</Link>摆
          {isInEnglish(preview?.standing)
            ? '。写好了英文的拍摄说明，这里不会跟着写，站位要在英文里改。'
            : '，这里会跟着写好；你自己写的不会换掉。'}
        </p>
        {replacedBlocking && editor.changed && (
          <Notice tone="warning">
            <p>下面是你写的，还没有保存。新的分法里原来写的是：“{replacedBlocking}”</p>
            <div className="actions">
              <Button
                size="small"
                onClick={() => {
                  setMine(editor.form.blocking);
                  editor.edit({ blocking: replacedBlocking });
                }}
              >
                用原来写的
              </Button>
            </div>
          </Notice>
        )}
        {mine !== null && editor.form.blocking === replacedBlocking && (
          <div>
            <Button
              size="small"
              icon={RotateCcw}
              onClick={() => {
                editor.edit({ blocking: mine });
                setMine(null);
              }}
            >
              改回自己写的
            </Button>
          </div>
        )}
        <TextArea
          label="开场站位"
          value={editor.form.blocking}
          onChange={(blocking) => editor.edit({ blocking })}
          maxLength={BLOCKING_MAX_LENGTH}
          rows={2}
          placeholder="例如：阿栀站在左侧朝右看，陆沉在右侧背对镜头，中间隔着一张长椅"
        />
        <SaveSection
          editor={editor}
          describe={({ blocking }) => [{ label: '开场站位', value: blocking }]}
        />
      </form>
    </details>
  );
}

const PLACE_MAX = BLOCKING_PLACES.length - 1;
const xOf = (place: number) => 12 + (place / PLACE_MAX) * 76;
const FACING_ICONS = {
  朝左: ArrowLeft,
  朝右: ArrowRight,
  面向镜头: UserRound,
  背对镜头: UserRound,
} as const;

function Stage() {
  const { blocking: editor, editor: shotEditor, characters, preview } = useShot();
  const people = shotEditor.form.cast.flatMap(({ characterId, lookId }) => {
    const character = characters.find(({ id }) => id === characterId);
    if (!character) return [];
    const look = character.looks.find(({ id }) => id === lookId);
    return [{ name: character.name, imageId: look?.imageId ?? null }];
  });
  const names = people.map(({ name }) => name);
  const text = editor.form.blocking.trim();
  // 文字里可能还有后来不出场的人，所以按全部角色的名字读。
  const read = readBlocking(
    text,
    characters.map(({ name }) => name),
  );
  const spots = read ? fillBlocking(read, names) : defaultBlocking(names);
  const added = read ? names.filter((name) => !read.some((spot) => spot.name === name)) : [];
  const gone = read ? read.filter(({ name }) => !names.includes(name)).map((one) => one.name) : [];
  /** 主人自己写的，拖了之后会换掉，留着好改回去。 */
  const [replaced, setReplaced] = useState<string | null>(null);
  const change = (name: string, changes: Partial<BlockingSpot>) => {
    if (!read && text) setReplaced(text);
    const next = spots.map((spot) => (spot.name === name ? { ...spot, ...changes } : spot));
    editor.edit({ blocking: writeBlocking(next) });
  };
  return (
    <div className="stack">
      <div className="blocking-stage" data-guess={read === null}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path d="M50 92 L4 4 M50 92 L96 4" vectorEffect="non-scaling-stroke" />
        </svg>
        <Camera size={16} className="blocking-camera" aria-hidden />
        {spots.map((spot, index) => (
          <Person
            key={spot.name}
            spot={spot}
            // 站在同一处的错开一点，不会完全盖住。
            shift={spots.slice(0, index).filter((one) => one.place === spot.place).length}
            isGuess={added.includes(spot.name)}
            imageId={people.find(({ name }) => name === spot.name)?.imageId ?? null}
            onChange={(changes) => change(spot.name, changes)}
          />
        ))}
      </div>
      {added.length + gone.length > 0 && (
        <Notice tone="warning">
          <p>
            {added.length > 0 && `${added.join('、')}还没有写进站位，图上先放在空的地方。`}
            {gone.length > 0 && `站位里还写着${gone.join('、')}，已经不出场了。`}
            拖一下，或者按下面的按钮，文字就和图上一样；别人的位置不变。
          </p>
          <div className="actions">
            <Button
              size="small"
              icon={Check}
              onClick={() => editor.edit({ blocking: writeBlocking(spots) })}
            >
              照图上的写
            </Button>
          </div>
        </Notice>
      )}
      {preview && <p className="hint">{BLOCKING_SENT[preview.standing]}</p>}
      <p className="hint">
        {read
          ? '拖动人物换位置，点一下换朝向。键盘：← → 换位置，↑ ↓ 前后，回车换朝向。'
          : text
            ? '现在的站位是自己写的，图上画不出来。拖动图上的人，会换成拖出来的写法。'
            : preview?.standing === 'englishOnly'
              ? '图上的人是随便放的，不是英文里写的站位。拖动他们就会写上“开场站位”。'
              : '还没有写站位，由模型决定。拖动图上的人就会写上。'}
      </p>
      {replaced !== null && replaced !== text && (
        <div>
          <Button
            size="small"
            icon={RotateCcw}
            onClick={() => {
              editor.edit({ blocking: replaced });
              setReplaced(null);
            }}
          >
            改回自己写的
          </Button>
        </div>
      )}
    </div>
  );
}

/** 图上的一个人。只有五处可以站，松手时落到最近的一处，写出来的话才明确。 */
function Person({
  spot,
  shift,
  isGuess,
  imageId,
  onChange,
}: {
  spot: BlockingSpot;
  shift: number;
  /** 文字里还没有写到。 */
  isGuess: boolean;
  imageId: string | null;
  onChange: (changes: Partial<BlockingSpot>) => void;
}) {
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const { name, place, isBack, facing } = spot;
  const isLocked = useLocked(false);
  const turn = () => {
    const at = BLOCKING_FACINGS.indexOf(facing);
    onChange({ facing: BLOCKING_FACINGS[(at + 1) % BLOCKING_FACINGS.length] ?? facing });
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const stage = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!start.current || !stage) return;
    const { x, y } = start.current;
    if (Math.hypot(event.clientX - x, event.clientY - y) > 4) start.current.moved = true;
    if (!start.current.moved) return;
    const left = ((event.clientX - stage.left) / stage.width) * 100;
    const next = Math.min(PLACE_MAX, Math.max(0, Math.round(((left - 12) / 76) * PLACE_MAX)));
    const back = event.clientY - stage.top < stage.height * 0.4;
    if (next !== place || back !== isBack) onChange({ place: next, isBack: back });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const changes = {
      ArrowLeft: { place: Math.max(0, place - 1) },
      ArrowRight: { place: Math.min(PLACE_MAX, place + 1) },
      ArrowUp: { isBack: true },
      ArrowDown: { isBack: false },
    }[event.key];
    if (!changes) return;
    event.preventDefault();
    onChange(changes);
  };
  const Icon = FACING_ICONS[facing];
  const where = `${BLOCKING_PLACES[place]}${isBack ? '靠后' : ''}，${facing}`;
  return (
    <button
      type="button"
      role="slider"
      disabled={isLocked}
      className={classes('blocking-person', isBack && 'back', isGuess && 'guess')}
      style={{ left: `calc(${xOf(place)}% + ${shift * 12}px)` }}
      aria-label={`${name}的位置`}
      aria-valuemin={0}
      aria-valuemax={PLACE_MAX}
      aria-valuenow={place}
      aria-valuetext={where}
      title={`${name}在${where}`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, y: event.clientY, moved: false };
      }}
      onPointerMove={onPointerMove}
      onPointerUp={() => {
        // 没有拖动，只是点了一下。
        if (start.current && !start.current.moved) turn();
        start.current = null;
      }}
      onPointerCancel={() => {
        start.current = null;
      }}
      onClick={(event) => {
        // 键盘的回车和空格。鼠标的在松手时已经处理过。
        if (event.detail === 0) turn();
      }}
      onKeyDown={onKeyDown}
    >
      <ImageThumb imageId={imageId} />
      <span className={classes('blocking-facing', facing === '背对镜头' && 'away')}>
        <Icon size={11} aria-hidden />
      </span>
      <span className="blocking-name">{name}</span>
    </button>
  );
}
