import { findDoubts, type SongTiming, sectionLabel } from '@green-fruit/shared';
import { useMemo } from 'react';
import { clock } from '../preview/words.ts';
import { classes } from '../ui/classes.ts';

/** 听可疑的字时，从那一句前面一点开始放。 */
const LEAD_MS = 1000;

/**
 * 每一句歌词几时唱。正在唱的那一句标出来；可能没有唱准的字画波浪线，后面写听成了什么。点一句就从那里听。
 */
export function Lyrics({
  timing,
  atMs,
  onPlay,
}: {
  timing: SongTiming;
  /** 正放到哪里，没有在放是 null。 */
  atMs: number | null;
  onPlay: (atMs: number) => void;
}) {
  const doubts = useMemo(() => findDoubts(timing), [timing]);
  return (
    <ol className="song-lines" aria-label="歌词">
      {timing.lines.map((line, index) => {
        const doubt = doubts[index];
        const isSung = atMs !== null && atMs >= line.startMs && atMs < line.endMs + 200;
        const isFirst = index === 0 || timing.lines[index - 1]?.section !== line.section;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: 同样的句子会唱几遍，先后不会变
          <li key={index} aria-current={isSung || undefined}>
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
          </li>
        );
      })}
    </ol>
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
