import {
  AUTO_LINE,
  type Character,
  LINE_TEXT_MAX_LENGTH,
  LINE_TONE_MAX_LENGTH,
  type Line,
  SPEECH_PAUSE_MS,
} from '@green-fruit/shared';
import {
  ArrowDown,
  ArrowUp,
  Ellipsis,
  MessageCircle,
  Mic,
  Plus,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { ImageThumb } from '../MediaPlayer.tsx';
import { PriceHold, PriceMemoryContext } from '../PriceHold.tsx';
import { nextSpeaker, withText } from '../ShotFields.tsx';
import { markColor } from '../script/marks.ts';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { TextArea, TextField } from '../ui/Field.tsx';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { LineDeliveryFields } from '../voices/DeliveryFields.tsx';
import { useShot, useSpeechMemory } from './ShotProvider.tsx';
import { LineSpeechView, type Speech, SpeechFooter, useSpeech } from './Speech.tsx';

/** 常用的几种停顿，别处写了别的也列上。 */
const PAUSES = [
  0, 100, 200, 300, 400, 500, 600, 800, 1000, 1200, 1500, 2000, 2500, 3000, 4000, 5000,
];
const pausesFor = (now: number) =>
  [...new Set([...PAUSES, now])]
    .sort((a, b) => a - b)
    .map((ms) => ({
      value: String(ms),
      label: `${ms / 1000} 秒${ms === SPEECH_PAUSE_MS ? '（平常）' : ms === 0 ? '（不停）' : ''}`,
    }));

/** 台词和配音，一句一条，按说话的先后。文字和画面一起保存；配音、录音和选用马上算数。 */
export function Lines() {
  const { shot, characters, editor, jobs, failure, refresh } = useShot();
  const { form, edit } = editor;
  const { lines } = form;
  const speech = useSpeech();
  const memory = useSpeechMemory();
  const setLines = (next: Line[]) => edit({ ...form, lines: next });
  const speaker = nextSpeaker(form) ?? characters[0]?.id;
  return (
    <section id="speech" tabIndex={-1} className="lines" aria-label="配音">
      <h2>台词</h2>
      <PriceMemoryContext value={memory}>
        <PriceHold offer={speech.offer}>
          {lines.map((line, index) => (
            <LineCard
              key={line.id}
              line={line}
              index={index}
              lines={lines}
              onLines={setLines}
              speech={speech}
            />
          ))}
          {speaker ? (
            <div>
              <Button
                size="small"
                icon={Plus}
                onClick={() =>
                  setLines([
                    ...lines,
                    {
                      id: crypto.randomUUID(),
                      characterId: speaker,
                      text: '',
                      tone: '',
                      offscreen: false,
                      pauseMs: SPEECH_PAUSE_MS,
                      delivery: AUTO_LINE,
                    },
                  ])
                }
              >
                加一句台词
              </Button>
            </div>
          ) : (
            <p className="hint">这部作品还没有角色，先建好角色才能写台词。</p>
          )}
          {jobs && shot.lines.length > 0 && <SpeechFooter speech={speech} />}
        </PriceHold>
      </PriceMemoryContext>
      {!jobs && shot.lines.length > 0 && (
        <Notice tone="error">
          <p>配音没有读到：{failure}。画面和台词照样能改。</p>
          <div className="actions">
            <Button unlocked size="small" icon={RotateCw} onClick={() => void refresh()}>
              重试
            </Button>
          </div>
        </Notice>
      )}
    </section>
  );
}

function LineCard({
  line,
  index,
  lines,
  onLines,
  speech,
}: {
  line: Line;
  index: number;
  lines: readonly Line[];
  onLines: (lines: Line[]) => void;
  speech: Speech;
}) {
  const { shot, characters, editor, jobs } = useShot();
  const change = (changes: Partial<Line>) =>
    onLines(lines.map((one, at) => (at === index ? { ...one, ...changes } : one)));
  const swap = (at: number) => {
    const next = [...lines];
    next.splice(at, 2, ...lines.slice(at, at + 2).reverse());
    onLines(next);
  };
  const at = characters.findIndex(({ id }) => id === line.characterId);
  const color = markColor(Math.max(at, 0));
  const name = `第 ${index + 1} 句`;
  // 没保存的这一句还没有配音；改过字的，配音还是原来那句的，保存之后会标出来。
  const row = speech.rows.find((one) => one.line.id === line.id);
  const isRecording = row?.speech.takes.some(
    ({ jobId, uploaded }) => uploaded && jobId === row.speech.currentId,
  );
  return (
    <fieldset className="line" aria-label={`${name}台词`}>
      <div className="line-header">
        <ImageThumb imageId={faceOf(characters[at], editor.form.cast)} />
        <Select
          label="说话的角色"
          hideLabel
          value={line.characterId}
          options={characters.map(({ id, name: label }) => ({ value: id, label }))}
          onChange={(characterId) => change({ characterId })}
        />
        <TextField
          label="语气"
          hideLabel
          value={line.tone}
          onChange={(tone) => change({ tone })}
          maxLength={LINE_TONE_MAX_LENGTH}
          placeholder="语气，例如：克制"
        />
        <Menu
          align="end"
          trigger={<IconButton icon={Ellipsis} size="small" label={`${name}的更多操作`} />}
        >
          <MenuItem
            icon={line.offscreen ? MessageCircle : Mic}
            onSelect={() => change({ offscreen: !line.offscreen })}
          >
            {line.offscreen ? '改成开口说' : '改成画外音（不对口型）'}
          </MenuItem>
          {index > 0 && (
            <MenuItem icon={ArrowUp} onSelect={() => swap(index - 1)}>
              上移{name}
            </MenuItem>
          )}
          {index < lines.length - 1 && (
            <MenuItem icon={ArrowDown} onSelect={() => swap(index)}>
              下移{name}
            </MenuItem>
          )}
          <MenuItem
            icon={Trash2}
            danger
            onSelect={() => onLines(lines.filter((one) => one !== line))}
          >
            删除{name}
          </MenuItem>
        </Menu>
      </div>
      {line.offscreen && (
        <p>
          <Badge icon={Mic}>画外音，不对口型</Badge>
        </p>
      )}
      <TextArea
        label="台词原文"
        hideLabel
        value={line.text}
        // 一句台词不能换行，粘贴进来的换行当作空格。
        onChange={(typed) => {
          const text = typed.replaceAll(/[\r\n]+/g, ' ');
          change({ text, delivery: withText(line, text) });
        }}
        // 台词长了会折行显示，但回车仍然是保存。
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
        maxLength={LINE_TEXT_MAX_LENGTH}
        rows={1}
        required
        placeholder="台词原文，会一字不差地念出来"
      />
      <Select
        className="line-pause"
        label="说之前停"
        value={String(line.pauseMs)}
        options={pausesFor(line.pauseMs)}
        onChange={(pauseMs) => change({ pauseMs: Number(pauseMs) })}
      />
      <LineDeliveryFields
        name={name}
        text={line.text}
        value={line.delivery}
        usual={characters[at]?.delivery}
        note={
          row?.speech.simulated
            ? '现在是模拟的声音，用不上怎么念。换成真的音色之后才算数。'
            : isRecording
              ? '现在用的是自己上传的录音，怎么念只影响生成的配音。'
              : ''
        }
        onChange={(delivery) => change({ delivery })}
      />
      {row ? (
        <LineSpeechView row={row} color={color} all={speech} />
      ) : (
        // 没有读到时，下面写了。
        (jobs || shot.lines.every(({ id }) => id !== line.id)) && (
          <span className="muted">保存之后才能配音</span>
        )
      )}
    </fieldset>
  );
}

/** 用出场时的造型认人；不出场的用他的第一个造型。 */
function faceOf(
  character: Character | undefined,
  cast: readonly { characterId: string; lookId: string }[],
): string | null {
  const worn = cast.find(({ characterId }) => characterId === character?.id)?.lookId;
  const look = character?.looks.find(({ id }) => id === worn) ?? character?.looks[0];
  return look?.imageId ?? null;
}
