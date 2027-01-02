import {
  describeSpan,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_SIZES,
  type Shot,
  type ShotSize,
  type SongCut,
  type SongTiming,
  sungIn,
} from '@green-fruit/shared';
import {
  Clapperboard,
  Columns2,
  Combine,
  MoveHorizontal,
  PencilLine,
  RotateCcw,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { shotPagePath } from '../links.ts';
import { ImageThumb } from '../MediaPlayer.tsx';
import { Problem } from '../Problems.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { useAction } from '../useAction.ts';
import type { CutRow } from './useCutting.ts';
import { precise, SIZE_NAMES } from './words.ts';

/** 选中的镜头：从几时到几时，拍什么，谁在唱，在哪里。改了马上存。 */
export function CutInspector({
  cut,
  timing,
  row,
  splitMs,
  canJoin,
  isOff,
  onChange,
  onSplit,
  onJoin,
  onStartOver,
}: {
  cut: SongCut;
  timing: SongTiming;
  row: CutRow;
  /** 从哪里拆开，isHere 是播放头正好在里面。太短、拆不了的为 null。 */
  splitMs: { startMs: number; isHere: boolean } | null;
  canJoin: boolean;
  /** 现在用的视频对不上这里了。 */
  isOff: boolean;
  onChange: (changes: { singerId?: string | null; locationId?: string }) => void;
  onSplit: () => void;
  onJoin: () => void;
  onStartOver: () => void;
}) {
  const { characters, locations, seconds, work } = cut;
  const { startMs, endMs, number, singerId } = row;
  const [isEditing, setEditing] = useState(false);
  const span = { startMs, endMs, singerId: singerId ?? null };
  const phrases = sungIn(span, timing);
  const note = describeSpan(span, timing, seconds);
  const faceOf = (id: string | null | undefined) =>
    characters.find((one) => one.id === id)?.imageId ?? null;
  const place = locations.find(({ id }) => id === row.locationId);
  return (
    <div className="inspector-section cut-inspector">
      <header className="cut-title">
        <h2>{number === null ? '新镜头' : `镜头 ${number}`}</h2>
        <span className="muted">
          {precise(startMs)} 到 {precise(endMs)}，{((endMs - startMs) / 1000).toFixed(2)} 秒
        </span>
      </header>
      <div className="cut-action">
        <p className={row.action ? undefined : 'muted'}>{row.action || '还没有写拍什么。'}</p>
        <Button
          size="small"
          icon={PencilLine}
          disabled={number === null}
          onClick={() => setEditing(true)}
        >
          {row.action ? '改画面' : '写画面'}
        </Button>
      </div>
      <div className="cut-fields">
        <div className="cut-singer">
          <ImageThumb imageId={faceOf(singerId)} />
          <Select
            label="谁在唱"
            value={singerId ?? ''}
            options={[
              { value: '', label: '不唱' },
              ...characters.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            onChange={(next) => onChange({ singerId: next || null })}
          />
        </div>
        {characters.length === 0 && (
          <p className="hint">
            还没有人物。<Link to={`/works/${work.id}/characters/new`}>去新建唱歌的人</Link>
            ，再回来选。
          </p>
        )}
        <div className="field">
          <span className="field-label">{singerId ? '唱哪几句' : '这时歌里在唱'}</span>
          {phrases.length === 0 ? (
            <p className="muted">没有人在唱</p>
          ) : (
            <ul className="cut-phrases">
              {phrases.map(({ text, isWhole }) => (
                <li key={text}>
                  {text}
                  {!isWhole && <span className="muted">（半句）</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="cut-singer">
          <ImageThumb imageId={place?.imageId ?? null} />
          <Select
            label="在哪里"
            value={row.locationId ?? ''}
            options={locations.map(({ id, name }) => ({ value: id, label: name }))}
            onChange={(locationId) => onChange({ locationId })}
          />
        </div>
      </div>
      <Notice tone={note.tone === 'ok' ? 'success' : note.tone}>
        <p>{note.text}</p>
      </Notice>
      {isOff && number !== null && (
        <Notice tone="warning">
          <p>
            拍好的视频和现在的切点或者歌对不上了。
            <Link to={shotPagePath(row.id)}>去看哪里不对</Link>
          </p>
        </Notice>
      )}
      <p className="cut-tip muted">
        <MoveHorizontal size={15} aria-hidden />
        <span>
          拖两个镜头中间的线就能改切点，会吸到小节和句子的头尾，按着 Alt
          不吸。选中那条线之后，左右键一次一帧。只动左右两个，别的不变。
        </span>
      </p>
      <div className="actions">
        <Button
          icon={Columns2}
          disabled={!splitMs}
          title={splitMs ? `在 ${precise(splitMs.startMs)} 拆开` : '太短了，拆开之后不到 1 秒'}
          onClick={onSplit}
        >
          {splitMs?.isHere ? '从播放头拆开' : '从中间拆开'}
        </Button>
        <Button icon={Combine} disabled={!canJoin} onClick={onJoin}>
          和下一个合起来
        </Button>
      </div>
      <div className="actions">
        {number !== null && (
          <ButtonLink to={shotPagePath(row.id)} size="small" variant="quiet" icon={Clapperboard}>
            打开这个镜头
          </ButtonLink>
        )}
        <Button size="small" variant="quiet" icon={RotateCcw} onClick={onStartOver}>
          重新切一版…
        </Button>
      </div>
      {isEditing && <PictureDialog cut={cut} row={row} onClose={() => setEditing(false)} />}
    </div>
  );
}

/** 写拍什么和景别。别的细节在镜头自己的页面上写。 */
function PictureDialog({ cut, row, onClose }: { cut: SongCut; row: CutRow; onClose: () => void }) {
  const [action, setAction] = useState(row.action);
  const [size, setSize] = useState<ShotSize | ''>(row.size ?? '');
  const { run, busy, problem } = useAction();
  /** 打开时看到的是哪一版，别处改过就不盖掉。没收到回答再点时，用同一个编号。 */
  const [seen] = useState(() => cut.shots.find(({ id }) => id === row.id)?.version ?? 1);
  const [attempt] = useState(() => new Map<string, string>());
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run('保存', async () => {
      const content = { action: action.trim(), size: size || null };
      const key = JSON.stringify(content);
      const saveId = attempt.get(key) ?? crypto.randomUUID();
      attempt.set(key, saveId);
      const isSame = content.action === row.action && content.size === row.size;
      if (!isSame) {
        await api<Shot>('PATCH', `/api/shots/${row.id}`, {
          body: { version: seen, saveId, ...content },
        });
      }
      onClose();
    });
  };
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`镜头 ${row.number} 拍什么`}>
      <form className="form" onSubmit={submit} inert={busy}>
        <TextArea
          label="画面和动作"
          value={action}
          rows={5}
          maxLength={SHOT_ACTION_MAX_LENGTH}
          placeholder="这几秒里看得见的，例如：天台上，风吹起她的头发，她看向远处的灯塔"
          onChange={setAction}
        />
        <Select<ShotSize | ''>
          label="景别"
          value={size}
          options={[
            { value: '', label: '不指定' },
            ...SHOT_SIZES.map((one) => ({ value: one, label: SIZE_NAMES[one] })),
          ]}
          onChange={setSize}
        />
        <Problem text={problem} />
        <div className="actions">
          <Button type="submit" variant="primary" disabled={busy}>
            保存
          </Button>
          <Button onClick={onClose}>取消</Button>
        </div>
      </form>
    </Modal>
  );
}
