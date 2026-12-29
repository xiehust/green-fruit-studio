import {
  BLOCKING_MAX_LENGTH,
  type Character,
  type Segment,
  type Shot,
  type WorkSettings,
} from '@green-fruit/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api.ts';
import { JumpButton } from '../JumpButton.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { SaveSection } from '../SaveSection.tsx';
import {
  CastFields,
  DetailFields,
  describeShot,
  LineFields,
  MainFields,
  type ShotForm,
  toShotChanges,
  toShotForm,
} from '../ShotFields.tsx';
import { type Reminder, ShotProduction } from '../ShotProduction.tsx';
import { SegmentBox } from '../segment/SegmentBox.tsx';
import { Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';

/** 一个镜头：画面、出场角色、台词和开场站位，以及配音和视频。 */
export function ShotPage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<Shot>(`/api/shots/${encodeURIComponent(id)}`);
  return (
    <LoadedView state={state} reload={reload}>
      {(shot) => (
        // 合成一段或拆开之后，站位和候选都换了，重新来过。
        <WithCharacters key={shot.segment.id} shot={shot} reload={reload} />
      )}
    </LoadedView>
  );
}

function WithCharacters({ shot, reload: reloadShot }: { shot: Shot; reload: () => void }) {
  const { state, reload } = useLoad<WorkSettings>(`/api/works/${shot.work.id}/settings`);
  return (
    <LoadedView state={state} reload={reload}>
      {({ characters }) => <ShotView shot={shot} characters={characters} reload={reloadShot} />}
    </LoadedView>
  );
}

function ShotView({
  shot,
  characters,
  reload,
}: {
  shot: Shot;
  characters: Character[];
  reload: () => void;
}) {
  useEnterWork(shot.work.id, shot.episode.id);
  /** 每次保存后加 1，重新检查。 */
  const [saves, setSaves] = useState(0);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const save = async <T,>(url: string, body: object): Promise<T> => {
    try {
      return await api<T>('PATCH', url, { body });
    } finally {
      setSaves((count) => count + 1);
    }
  };
  const editor = useVersionedForm<Shot, ShotForm>({
    loaded: shot,
    toForm: toShotForm,
    toChanges: toShotChanges,
    send: (body) => save(`/api/shots/${shot.id}`, body),
  });
  // 开场站位属于生成段，和镜头分开保存。几个镜头合成一段时，站位只写一次。
  const blocking = useVersionedForm<Segment, BlockingForm>({
    loaded: shot.segment,
    toForm: (segment) => ({ blocking: segment.blocking }),
    toChanges: (form, saved) => {
      const next = form.blocking.trim();
      return { changes: next === saved.blocking ? {} : { blocking: next } };
    },
    send: (body) => save(`/api/segments/${shot.segment.id}`, body),
  });
  return (
    <Workspace
      title={`镜头 ${shot.number}`}
      inspectorLabel="画面和台词"
      inspector={
        <>
          <ShotFields editor={editor} characters={characters} />
          <SegmentBox shot={shot} unsaved={editor.changed || blocking.changed} onChanged={reload} />
          <BlockingFields editor={blocking} crowded={editor.form.cast.length >= 2} />
        </>
      }
    >
      <div className="back">
        <Link to={`/episodes/${shot.episode.id}`}>← {shot.episode.label}</Link>
      </div>
      <header className="page-header">
        <h1>镜头 {shot.number}</h1>
        <span className="muted">{shot.scene.label}</span>
        <nav className="page-actions" aria-label="前后镜头">
          {shot.previous && (
            <ButtonLink to={`/shots/${shot.previous.id}`} size="small" icon={ChevronLeft}>
              上一个：镜头 {shot.previous.number}
            </ButtonLink>
          )}
          {shot.next && (
            <ButtonLink
              to={`/shots/${shot.next.id}`}
              size="small"
              icon={ChevronRight}
              className="icon-end"
            >
              下一个：镜头 {shot.next.number}
            </ButtonLink>
          )}
        </nav>
      </header>
      {reminders.map(({ text, action, to }) => (
        <Notice key={to} tone="warning">
          <div className="reminder">
            <p>{text}</p>
            <JumpButton to={to}>{action}</JumpButton>
          </div>
        </Notice>
      ))}
      <ShotProduction
        shot={editor.saved}
        characters={characters}
        unsaved={editor.changed || blocking.changed}
        revision={saves}
        onReminders={setReminders}
      />
    </Workspace>
  );
}

function ShotFields({
  editor,
  characters,
}: {
  editor: ReturnType<typeof useVersionedForm<Shot, ShotForm>>;
  characters: Character[];
}) {
  const fields = { form: editor.form, onChange: editor.edit };
  return (
    <form
      className="inspector-section"
      onSubmit={(event) => {
        event.preventDefault();
        void editor.save();
      }}
    >
      <h2>画面和台词</h2>
      <MainFields {...fields} />
      <CastFields {...fields} characters={characters} />
      <LineFields {...fields} characters={characters} />
      <DetailFields {...fields} />
      <SaveSection editor={editor} describe={(shot) => describeShot(shot, characters)} />
    </form>
  );
}

interface BlockingForm {
  blocking: string;
}

function BlockingFields({
  editor,
  crowded,
}: {
  editor: ReturnType<typeof useVersionedForm<Segment, BlockingForm>>;
  /** 两人以上同场。不写站位的话，谁在哪边由模型决定，所以自动展开。 */
  crowded: boolean;
}) {
  return (
    <details
      className="inspector-section"
      open={crowded || editor.changed || editor.saved.blocking !== ''}
    >
      <summary>开场站位（可以留空，两人以上同场时建议填写）</summary>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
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
