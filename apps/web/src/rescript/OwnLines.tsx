import {
  type KnownSettings,
  LINE_TEXT_MAX_LENGTH,
  LINE_TONE_MAX_LENGTH,
  type OwnLine,
  SHOT_LINES_MAX,
} from '@green-fruit/shared';
import { Plus, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../ui/Button.tsx';
import { Checkbox, TextArea, TextField } from '../ui/Field.tsx';
import { CharacterSelect } from './CharacterSelect.tsx';
import { NOBODY } from './decisions.ts';

/** 自己写这几句台词：谁说的、说什么、什么语气。 */
export function OwnLines({
  lines,
  known,
  emptyNote,
  onChange,
}: {
  lines: readonly OwnLine[];
  known: KnownSettings;
  /** 一句都没有时的说明。 */
  emptyNote: string;
  onChange: (lines: OwnLine[]) => void;
}) {
  const update = (index: number, change: Partial<OwnLine>) =>
    onChange(lines.map((line, at) => (at === index ? { ...line, ...change } : line)));
  return (
    <div className="rescript-lines">
      {lines.length === 0 && <p className="muted">{emptyNote}</p>}
      {lines.map((line, index) => (
        <fieldset
          // biome-ignore lint/suspicious/noArrayIndexKey: 新的台词还没有编号，只会加在最后
          key={index}
          className="rescript-line"
        >
          <legend>第 {index + 1} 句台词</legend>
          <div className="rescript-line-head">
            <CharacterSelect
              label="谁说的"
              value={line.character}
              known={known}
              onChange={(character) => update(index, { character })}
            />
            <TextField
              label="语气"
              value={line.tone}
              onChange={(tone) => update(index, { tone })}
              maxLength={LINE_TONE_MAX_LENGTH}
            />
          </div>
          <TextArea
            label="台词"
            value={line.text}
            onChange={(text) => update(index, { text: text.replace(/\r?\n/g, '') })}
            maxLength={LINE_TEXT_MAX_LENGTH}
          />
          <div className="rescript-line-foot">
            <Checkbox
              checked={line.offscreen}
              onChange={(offscreen) => update(index, { offscreen })}
            >
              画外音或心声
            </Checkbox>
            <IconButton
              size="small"
              icon={Trash2}
              label={`去掉第 ${index + 1} 句台词`}
              onClick={() => onChange(lines.filter((_, at) => at !== index))}
            />
          </div>
        </fieldset>
      ))}
      {lines.length < SHOT_LINES_MAX && (
        <Button
          size="small"
          variant="quiet"
          icon={Plus}
          onClick={() =>
            onChange([
              ...lines,
              {
                character: lines.at(-1)?.character ?? NOBODY,
                text: '',
                tone: '',
                offscreen: false,
              },
            ])
          }
        >
          再加一句台词
        </Button>
      )}
    </div>
  );
}
