import {
  EPISODE_TITLE_MAX_LENGTH,
  type Episode,
  type ReferenceSummary,
  type Scene,
  type WorkSettings,
} from '@green-fruit/shared';
import { type ReactNode, useState } from 'react';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { TextField } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { notify } from '../ui/Toast.tsx';
import { UnsavedScope } from '../unsaved.tsx';
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { NewScene, SceneEditor } from './SceneForms.tsx';

/** 里面有表单的对话框。写到一半时，关掉之前先问。 */
function FormDialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const confirm = useConfirm();
  const [unsaved] = useState(() => new Set<string>());
  async function close() {
    if (unsaved.size > 0) {
      const leave = await confirm({
        title: '有未保存的修改',
        body: '关掉后会丢失。确定要关掉吗？',
        confirm: '关掉，不保存',
        cancel: '留在这里',
        danger: true,
      });
      if (!leave) return;
    }
    onClose();
  }
  return (
    <Modal open={open} onClose={() => void close()} title={title}>
      <UnsavedScope value={unsaved}>{children}</UnsavedScope>
    </Modal>
  );
}

/** 改一集的标题。 */
export function EpisodeDialog({
  open,
  episode,
  label,
  onClose,
}: {
  open: boolean;
  episode: Episode;
  label: string;
  onClose: () => void;
}) {
  return (
    <FormDialog open={open} title={label} onClose={onClose}>
      <EpisodeForm episode={episode} />
    </FormDialog>
  );
}

function EpisodeForm({ episode }: { episode: Episode }) {
  const editor = useVersionedForm<Episode, { title: string }>({
    loaded: episode,
    toForm: ({ title }) => ({ title }),
    toChanges: (form, saved) => {
      const title = form.title.trim();
      return { changes: title === saved.title ? {} : { title } };
    },
    send: (body) => api('PATCH', `/api/episodes/${episode.id}`, { body }),
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void editor.save();
      }}
    >
      <TextField
        label="标题"
        value={editor.form.title}
        onChange={(title) => editor.edit({ title })}
        maxLength={EPISODE_TITLE_MAX_LENGTH}
        data-first-focus
      />
      <SaveSection editor={editor} describe={({ title }) => [{ label: '标题', value: title }]} />
    </form>
  );
}

/** 改一场的地点和时间。scene 为 null 时不显示。 */
export function SceneDialog({
  scene,
  workId,
  onClose,
}: {
  scene: Scene | null;
  workId: string;
  onClose: () => void;
}) {
  return (
    <FormDialog open={scene !== null} title="改地点和时间" onClose={onClose}>
      {scene && (
        <WithLocations workId={workId}>
          {(locations) => <SceneEditor scene={scene} locations={locations} />}
        </WithLocations>
      )}
    </FormDialog>
  );
}

export function NewSceneDialog({
  open,
  episode,
  onClose,
}: {
  open: boolean;
  episode: Episode;
  onClose: () => void;
}) {
  return (
    <FormDialog open={open} title="新建一场" onClose={onClose}>
      <WithLocations workId={episode.work.id}>
        {(locations) => (
          <NewScene
            url={`/api/episodes/${episode.id}`}
            workId={episode.work.id}
            locations={locations}
            onCreated={async () => {
              onClose();
              notify('新建好了，排在最后。接着往里加镜头');
            }}
          />
        )}
      </WithLocations>
    </FormDialog>
  );
}

function WithLocations({
  workId,
  children,
}: {
  workId: string;
  children: (locations: ReferenceSummary[]) => ReactNode;
}) {
  const { state, reload } = useLoad<WorkSettings>(`/api/works/${workId}/settings`);
  return (
    <LoadedView state={state} reload={reload}>
      {({ locations }) => children(locations)}
    </LoadedView>
  );
}
