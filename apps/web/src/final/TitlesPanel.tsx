import {
  TITLE_KIND_LABELS,
  TITLE_KINDS,
  TITLE_LINES_MAX,
  TITLE_MIN_MS,
  TITLE_PLACE_LABELS,
  TITLE_PLACES,
  TITLE_TEXT_MAX_LENGTH,
  TITLES_MAX,
  type Title,
  titleLinesOf,
} from '@green-fruit/shared';
import { Play, Plus, Timer, Trash2 } from 'lucide-react';
import type { RefObject } from 'react';
import type { PreviewPlayer } from '../preview/player.ts';
import { Button, IconButton } from '../ui/Button.tsx';
import { Segmented, TextArea } from '../ui/Field.tsx';
import { SecondsField } from '../ui/SecondsField.tsx';

/** 刚加上时显示多久。 */
const TITLE_MS = 3500;
const CREDITS_MS = 6000;
/** 片名从开头之后这么久出来，片尾在结尾之前这么久收起。 */
const EDGE_MS = 1000;
/** 改了之后停在哪里看：已经完全出来了。 */
const LOOK_MS = 700;

/** 片名和片尾的名单：写什么、放在哪里、几时出来。看到的和导出来的是同一张图。 */
export function TitlesPanel({
  titles,
  name,
  durationMs,
  onChange,
  player,
}: {
  titles: readonly Title[];
  /** 这一集的名字，刚加上片名时先写它。 */
  name: string;
  /** 成片有多长。 */
  durationMs: number;
  onChange: (titles: Title[]) => void;
  player: RefObject<PreviewPlayer | null>;
}) {
  /** 换上新的清单之后才移得过去。 */
  const look = ({ startMs, endMs }: Title) =>
    requestAnimationFrame(() =>
      player.current?.seek(Math.min(startMs + LOOK_MS, (startMs + endMs) / 2)),
    );
  const add = (kind: Title['kind']) => {
    const lengthMs = Math.min(kind === 'title' ? TITLE_MS : CREDITS_MS, durationMs);
    const latest = Math.max(0, durationMs - lengthMs);
    const startMs = Math.min(latest, kind === 'title' ? EDGE_MS : Math.max(0, latest - EDGE_MS));
    const title: Title = {
      ...{ id: crypto.randomUUID(), kind, startMs, endMs: startMs + lengthMs },
      ...(kind === 'title'
        ? { text: name, place: 'middle' }
        : { text: '导演：\n制作：', place: 'left' }),
    };
    onChange([...titles, title]);
    look(title);
  };
  return (
    <div className="inspector-section">
      <h2>片名和片尾</h2>
      {titles.length === 0 && (
        <p className="muted">在画面上加几行字，例如开头的片名，片尾的“作曲、演唱”“出品”。</p>
      )}
      {titles.map((title, index) => {
        const change = (changes: Partial<Title>) => {
          const next = { ...title, ...changes };
          onChange(titles.map((one) => (one.id === title.id ? next : one)));
          if (!('text' in changes)) look(next);
        };
        const which = `第 ${index + 1} 条`;
        const isEmpty = titleLinesOf(title.text).length === 0;
        const isLate = title.startMs >= durationMs;
        return (
          <fieldset key={title.id} className="final-title" aria-label={`${which}字`}>
            <div className="final-title-head">
              <Segmented
                label="样子"
                hideLabel
                value={title.kind}
                options={TITLE_KINDS.map((value) => ({ value, label: TITLE_KIND_LABELS[value] }))}
                onChange={(kind) => change({ kind })}
              />
              <span className="final-title-tools">
                <IconButton
                  unlocked
                  icon={Play}
                  size="small"
                  label={`看${which}`}
                  onClick={() => {
                    player.current?.pause();
                    player.current?.seek(Math.max(0, title.startMs - 300));
                    void player.current?.play();
                  }}
                />
                <IconButton
                  icon={Trash2}
                  size="small"
                  label={`去掉${which}`}
                  onClick={() => onChange(titles.filter(({ id }) => id !== title.id))}
                />
              </span>
            </div>
            <TextArea
              label={`${which}写什么`}
              hideLabel
              rows={title.kind === 'title' ? 1 : 3}
              maxLength={TITLE_TEXT_MAX_LENGTH}
              value={title.text}
              hint={
                isEmpty
                  ? '还没有写字，写上才能保存'
                  : title.kind === 'credits'
                    ? `一行一项，例如“作曲：某某”，最多 ${TITLE_LINES_MAX} 行`
                    : undefined
              }
              onChange={(text) =>
                change({ text: text.split('\n').slice(0, TITLE_LINES_MAX).join('\n') })
              }
            />
            <Segmented
              label="位置"
              hideLabel
              value={title.place}
              options={TITLE_PLACES.map((value) => ({ value, label: TITLE_PLACE_LABELS[value] }))}
              onChange={(place) => change({ place })}
            />
            <div className="final-times">
              <SecondsField
                label={`${which}从第几秒出来`}
                hideLabel
                value={title.startMs}
                max={title.endMs - TITLE_MIN_MS}
                onChange={(startMs) => change({ startMs })}
              />
              <IconButton
                icon={Timer}
                size="small"
                label={`${which}从播放头停着的地方出来`}
                onClick={() => {
                  const startMs = Math.round(player.current?.position ?? 0);
                  change({ startMs, endMs: Math.max(title.endMs, startMs + TITLE_MIN_MS) });
                }}
              />
              <span aria-hidden="true">到</span>
              <SecondsField
                label={`${which}到第几秒消失`}
                hideLabel
                value={title.endMs}
                min={title.startMs + TITLE_MIN_MS}
                max={Math.max(durationMs, title.endMs)}
                onChange={(endMs) => change({ endMs })}
              />
              <IconButton
                icon={Timer}
                size="small"
                label={`${which}到播放头停着的地方消失`}
                onClick={() => {
                  const endMs = Math.max(TITLE_MIN_MS, Math.round(player.current?.position ?? 0));
                  change({ endMs, startMs: Math.min(title.startMs, endMs - TITLE_MIN_MS) });
                }}
              />
            </div>
            {isLate && <p className="hint warn">成片没有这么长，这一条不会出来。</p>}
          </fieldset>
        );
      })}
      <div className="actions">
        <Button
          size="small"
          icon={Plus}
          disabled={titles.length >= TITLES_MAX}
          onClick={() => add('title')}
        >
          加片名
        </Button>
        <Button
          size="small"
          icon={Plus}
          disabled={titles.length >= TITLES_MAX}
          onClick={() => add('credits')}
        >
          加片尾名单
        </Button>
      </div>
    </div>
  );
}
