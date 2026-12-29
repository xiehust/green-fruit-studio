import { type ReferenceSummary, SCENE_TIME_MAX_LENGTH, type Scene } from '@green-fruit/shared';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { CreateProblems } from '../Problems.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Button } from '../ui/Button.tsx';
import { TextField } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { useCreate } from '../useCreate.ts';
import { useVersionedForm } from '../useVersionedForm.ts';

/** 新建和修改一场：在哪里、什么时间和光线。 */
interface SceneForm {
  locationId: string;
  time: string;
}

export function SceneEditor({
  scene,
  locations,
  onSaved,
}: {
  scene: Scene;
  locations: ReferenceSummary[];
  /** 不管存没存上都会叫，页面要重新读取。 */
  onSaved?: () => Promise<void>;
}) {
  const editor = useVersionedForm<Scene, SceneForm>({
    loaded: scene,
    toForm: ({ locationId, time }) => ({ locationId, time }),
    toChanges: (form, saved) => {
      const next = { locationId: form.locationId, time: form.time.trim() };
      const changed = Object.entries(next).filter(
        ([field, value]) => value !== saved[field as keyof SceneForm],
      );
      return { changes: Object.fromEntries(changed) };
    },
    send: async (body) => {
      try {
        return await api<Scene>('PATCH', `/api/scenes/${scene.id}`, { body });
      } finally {
        void onSaved?.();
      }
    },
  });
  return (
    <form
      className="form fold-body"
      onSubmit={(event) => {
        event.preventDefault();
        void editor.save();
      }}
    >
      <SceneFields form={editor.form} onChange={editor.edit} locations={locations} />
      <SaveSection
        editor={editor}
        describe={({ location, time }) => [
          { label: '地点', value: location.name },
          { label: '时间和光线', value: time },
        ]}
      />
    </form>
  );
}

function SceneFields({
  form,
  onChange,
  locations,
}: {
  form: SceneForm;
  onChange: (form: SceneForm) => void;
  locations: ReferenceSummary[];
}) {
  return (
    <div className="columns">
      <Select
        label="地点"
        value={form.locationId}
        required
        options={[
          { value: '', label: '请选择' },
          ...locations.map((location) => ({
            value: location.id,
            label: [
              location.name,
              location.disabledAt && '（已停用）',
              location.status === 'none' && '（还没定稿）',
            ]
              .filter(Boolean)
              .join(''),
            disabled: location.disabledAt !== null && location.id !== form.locationId,
          })),
        ]}
        onChange={(locationId) => onChange({ ...form, locationId })}
      />
      <TextField
        label="时间和光线"
        value={form.time}
        onChange={(time) => onChange({ ...form, time })}
        maxLength={SCENE_TIME_MAX_LENGTH}
        placeholder="例如：雨夜，站灯昏黄"
      />
    </div>
  );
}

export function NewScene({
  url,
  workId,
  locations,
  onCreated,
}: {
  url: string;
  workId: string;
  locations: ReferenceSummary[];
  onCreated: () => Promise<void>;
}) {
  const [form, setForm] = useState<SceneForm>({ locationId: '', time: '' });
  const { create, busy, problem, earlier } = useCreate<Scene>(`${url}/scenes`, form);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const created = await create({ locationId: form.locationId, time: form.time.trim() });
    if (created) await onCreated();
  }
  if (locations.length === 0) {
    return (
      <Notice tone="warning">
        <p>
          这部作品还没有地点，<Link to={`/works/${workId}/locations/new`}>先新建一个地点</Link>
          ，才能新建场。
        </p>
      </Notice>
    );
  }
  return (
    <form className="panel form" onSubmit={submit} inert={busy}>
      <h2>新建一场</h2>
      <SceneFields form={form} onChange={setForm} locations={locations} />
      <CreateProblems
        problem={problem}
        earlier={
          earlier && {
            name: [earlier.location.name, earlier.time].filter(Boolean).join(' · '),
            path: window.location.pathname,
          }
        }
      />
      <div className="actions">
        <Button type="submit" variant="primary">
          新建
        </Button>
      </div>
    </form>
  );
}
