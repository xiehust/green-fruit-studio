import {
  BLOCKING_MAX_LENGTH,
  type Character,
  type Segment,
  type Shot,
  type WorkSettings,
} from '@green-fruit/shared';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { SegmentPreviewCard } from '../SegmentPreviewCard.tsx';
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
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';

/** 一个镜头：画面、出场角色、台词和开场站位。 */
export function ShotPage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<Shot>(`/api/shots/${encodeURIComponent(id)}`);
  return (
    <LoadedView state={state} reload={reload}>
      {(shot) => <WithCharacters key={shot.id} shot={shot} />}
    </LoadedView>
  );
}

function WithCharacters({ shot }: { shot: Shot }) {
  const { state, reload } = useLoad<WorkSettings>(`/api/works/${shot.work.id}/settings`);
  return (
    <LoadedView state={state} reload={reload}>
      {({ characters }) => <ShotView shot={shot} characters={characters} />}
    </LoadedView>
  );
}

function ShotView({ shot, characters }: { shot: Shot; characters: Character[] }) {
  /** 每次保存后加 1，重新检查。 */
  const [saves, setSaves] = useState(0);
  const onSaved = () => setSaves((count) => count + 1);
  return (
    <>
      <p>
        <Link to={`/episodes/${shot.episode.id}`}>← {shot.episode.label}</Link>
      </p>
      <h1>镜头 {shot.number}</h1>
      <p className="muted">{shot.scene.label}</p>
      <ShotEditor loaded={shot} characters={characters} onSaved={onSaved} />
      <BlockingEditor loaded={shot.segment} onSaved={onSaved} />
      <SegmentPreviewCard key={saves} segmentId={shot.segment.id} />
    </>
  );
}

function ShotEditor({
  loaded,
  characters,
  onSaved,
}: {
  loaded: Shot;
  characters: Character[];
  onSaved: () => void;
}) {
  const editor = useVersionedForm<Shot, ShotForm>({
    loaded,
    toForm: toShotForm,
    toChanges: toShotChanges,
    send: async (body) => {
      try {
        return await api<Shot>('PATCH', `/api/shots/${loaded.id}`, { body });
      } finally {
        onSaved();
      }
    },
  });
  const fields = { form: editor.form, onChange: editor.edit };
  return (
    <form
      className="card wide block"
      onSubmit={(event) => {
        event.preventDefault();
        void editor.save();
      }}
    >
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

/** 开场站位属于生成段，和镜头分开保存。以后几个镜头合成一段时，站位只写一次。 */
function BlockingEditor({ loaded, onSaved }: { loaded: Segment; onSaved: () => void }) {
  const editor = useVersionedForm<Segment, BlockingForm>({
    loaded,
    toForm: ({ blocking }) => ({ blocking }),
    toChanges: (form, saved) => {
      const blocking = form.blocking.trim();
      return { changes: blocking === saved.blocking ? {} : { blocking } };
    },
    send: async (body) => {
      try {
        return await api<Segment>('PATCH', `/api/segments/${loaded.id}`, { body });
      } finally {
        onSaved();
      }
    },
  });
  return (
    <details className="block" open={loaded.blocking !== ''}>
      <summary>开场站位（可以留空，两人以上同场时建议填写）</summary>
      <form
        className="card wide"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        <label>
          开场站位
          <textarea
            value={editor.form.blocking}
            onChange={(event) => editor.edit({ blocking: event.target.value })}
            maxLength={BLOCKING_MAX_LENGTH}
            rows={2}
            placeholder="谁在左、谁在右、面朝哪、相距多远，例如：阿栀在左，脸朝右；陆沉在右，两人相距两步"
          />
        </label>
        <SaveSection
          editor={editor}
          describe={({ blocking }) => [{ label: '开场站位', value: blocking }]}
        />
      </form>
    </details>
  );
}
