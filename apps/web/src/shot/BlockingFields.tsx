import { BLOCKING_MAX_LENGTH } from '@green-fruit/shared';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { SaveSection } from '../SaveSection.tsx';
import { Button } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { blockingTitle, describeBlocking, suggestsBlocking } from './blocking-words.ts';
import { useShot } from './ShotProvider.tsx';

/** 开场站位：一段开头谁在哪里的一句话，给不看英文的模型用。 */
export function BlockingFields() {
  const { shot, blocking: editor, editor: shotEditor, replacedBlocking, preview } = useShot();
  /** 换成原来的那份之前，自己写的是什么。 */
  const [mine, setMine] = useState<string | null>(null);
  const state = {
    standing: preview?.standing ?? null,
    hasEnglish: shot.segment.shots[0]?.id === shot.id && Boolean(shot.english?.text.trim()),
  };
  return (
    <details
      className="inspector-section"
      open={
        suggestsBlocking(state, shotEditor.form.cast.length) ||
        editor.changed ||
        editor.saved.blocking !== ''
      }
    >
      <summary>{blockingTitle(state)}</summary>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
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
          hint={describeBlocking(state)}
        />
        <SaveSection
          editor={editor}
          describe={({ blocking }) => [{ label: '开场站位', value: blocking }]}
        />
      </form>
    </details>
  );
}
