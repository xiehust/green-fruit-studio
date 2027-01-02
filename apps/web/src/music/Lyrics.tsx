import {
  findDoubts,
  type LineTime,
  roomOf,
  type SongTiming,
  SUNG_MIN_MS,
  sectionLabel,
} from '@green-fruit/shared';
import { Play, Timer } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Problem } from '../Problems.tsx';
import { clock } from '../preview/words.ts';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { SecondsField } from '../ui/SecondsField.tsx';
import { useUnsaved } from '../unsaved.tsx';

/** 听可疑的字时，从那一句前面一点开始放。 */
const LEAD_MS = 1000;

/** 正在唱的是第几句，没有在唱是 -1。 */
export const findSung = (timing: SongTiming | null, atMs: number | null): number =>
  atMs === null || !timing
    ? -1
    : timing.lines.findIndex(({ startMs, endMs }) => atMs >= startMs && atMs < endMs + 200);

/**
 * 每一句歌词几时唱。正在唱的那一句标出来；可能没有唱准的字画波浪线，后面写听成了什么。点一句就从那里听。
 */
export function Lyrics({
  timing,
  sungIndex,
  onPlay,
  onRetime,
}: {
  timing: SongTiming;
  /** 正在唱的是第几句，见 findSung。 */
  sungIndex: number;
  onPlay: (atMs: number) => void;
  /** 改一句几时唱。候选还没有选用，不用改，不给。返回没有改成的原因，改好了是空的。 */
  onRetime?: (time: LineTime) => Promise<string>;
}) {
  const [editing, setEditing] = useState(-1);
  const doubts = useMemo(() => findDoubts(timing), [timing]);
  return (
    <ol className="song-lines" aria-label="歌词">
      {timing.lines.map((line, index) => {
        const doubt = doubts[index];
        const isFirst = index === 0 || timing.lines[index - 1]?.section !== line.section;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: 同样的句子会唱几遍，先后不会变
          <li key={index} aria-current={index === sungIndex || undefined}>
            {isFirst && line.section && (
              <span className="song-section">{sectionLabel(line.section)}</span>
            )}
            <button
              type="button"
              className="song-line"
              onClick={() => onPlay(Math.max(0, line.startMs - LEAD_MS))}
            >
              <span className="song-at">{clock(line.startMs)}</span>
              <span>
                {doubt ? <Marked text={line.text} marked={doubt.characters} /> : line.text}
              </span>
              {doubt?.note && <span className="song-doubt">可能{doubt.note}</span>}
            </button>
            {onRetime && editing !== index && (
              <IconButton
                icon={Timer}
                size="small"
                label={`改“${line.text}”几时唱`}
                className="song-retime"
                onClick={() => setEditing(index)}
              />
            )}
            {onRetime && editing === index && (
              <LineTimeForm
                timing={timing}
                index={index}
                onSave={onRetime}
                onPlay={onPlay}
                onClose={() => setEditing(-1)}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** 听着改一句的起止。字幕照它出，“照歌切”里也吸到它。 */
function LineTimeForm({
  timing,
  index,
  onSave,
  onPlay,
  onClose,
}: {
  timing: SongTiming;
  index: number;
  onSave: (time: LineTime) => Promise<string>;
  onPlay: (atMs: number) => void;
  onClose: () => void;
}) {
  const line = timing.lines[index] as SongTiming['lines'][number];
  const [was] = useState({ startMs: line.startMs, endMs: line.endMs });
  const [span, setSpan] = useState(was);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const room = roomOf(timing, index);
  useUnsaved(span.startMs !== was.startMs || span.endMs !== was.endMs);
  async function save() {
    setBusy(true);
    const found = await onSave({ index, ...span, was });
    setBusy(false);
    setProblem(found);
    if (!found) onClose();
  }
  return (
    <div className="song-time-form">
      <SecondsField
        label="从第几秒开始唱"
        value={span.startMs}
        min={Math.min(room.startMs, was.startMs)}
        max={span.endMs - SUNG_MIN_MS}
        onChange={(startMs) => setSpan({ ...span, startMs })}
      />
      <SecondsField
        label="唱到第几秒"
        value={span.endMs}
        min={span.startMs + SUNG_MIN_MS}
        max={Math.max(room.endMs, was.endMs)}
        onChange={(endMs) => setSpan({ ...span, endMs })}
      />
      <div className="actions">
        <Button size="small" variant="primary" disabled={busy} onClick={() => void save()}>
          保存
        </Button>
        <Button size="small" icon={Play} onClick={() => onPlay(Math.max(0, span.startMs - 300))}>
          听这一句
        </Button>
        <Button size="small" variant="quiet" onClick={onClose}>
          不改了
        </Button>
      </div>
      <Problem text={problem} />
    </div>
  );
}

/** 标出第几个字可疑。数法和 sungCharacters 一样：汉字一个算一个，外文一个词算一个。 */
function Marked({ text, marked }: { text: string; marked: readonly number[] }) {
  if (marked.length === 0) return text;
  let index = -1;
  const parts = text.split(/([\u4e00-\u9fff]|[A-Za-z']+)/);
  return parts.map((part, at) => {
    const isCharacter = at % 2 === 1;
    if (isCharacter) index += 1;
    const isMarked = isCharacter && marked.includes(index);
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: 一句里的字先后不会变
      <span key={at} className={classes(isMarked && 'song-unsure')}>
        {part}
      </span>
    );
  });
}
