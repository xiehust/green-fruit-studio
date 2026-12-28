import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { CreateProblems } from '../CreateProblems.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { SettingFields, type SettingForm, type SettingKind } from '../SettingFields.tsx';
import { useCreate } from '../useCreate.ts';
import { useLoad } from '../useLoad.ts';

const KINDS = {
  character: { label: '角色', path: 'characters', parent: 'works', back: '/settings' },
  location: { label: '地点', path: 'locations', parent: 'works', back: '/settings' },
  look: { label: '造型', path: 'looks', parent: 'characters', back: '' },
} as const;

/** 新建角色、造型或地点。建好后到它自己的页面选音色、上传参考图。 */
export function NewSettingPage({ kind }: { kind: SettingKind }) {
  const { id = '' } = useParams();
  const { parent, back } = KINDS[kind];
  const parentPath = `/${parent}/${encodeURIComponent(id)}`;
  // 先确认所属的作品或角色还在，也让人看清是给谁新建。
  const { state, reload } = useLoad<{ id: string; name: string }>(`/api${parentPath}`);
  return (
    <LoadedView state={state} reload={reload}>
      {({ name }) => (
        <NewSettingForm
          key={`${kind} ${id}`}
          kind={kind}
          parentName={name}
          parentPath={parentPath}
          backPath={`${parentPath}${back}`}
        />
      )}
    </LoadedView>
  );
}

function NewSettingForm({
  kind,
  parentName,
  parentPath,
  backPath,
}: {
  kind: SettingKind;
  parentName: string;
  parentPath: string;
  backPath: string;
}) {
  const { label, path } = KINDS[kind];
  const navigate = useNavigate();
  const [form, setForm] = useState<SettingForm>({ name: '', description: '' });
  const { create, busy, problem, earlier } = useCreate<{ id: string; name: string }>(
    `/api${parentPath}/${path}`,
    form,
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    const description = form.description.trim();
    const created = await create({
      name: form.name.trim(),
      ...(kind === 'character' ? { appearance: description } : { description }),
    });
    if (created) await navigate(`/${path}/${created.id}`);
  }

  return (
    <>
      <p>
        <Link to={backPath}>← {parentName}</Link>
      </p>
      <h1>新建{label}</h1>
      {/* 建好后会离开这一页，所以等待期间不接受输入，以免丢失。 */}
      <form className="card" onSubmit={submit} inert={busy}>
        <SettingFields kind={kind} form={form} onChange={setForm} />
        {kind !== 'location' && (
          <p className="muted">只能是虚构人物，不能使用真实演员或其他真人的肖像。</p>
        )}
        <CreateProblems
          problem={problem}
          earlier={earlier && { name: earlier.name, path: `/${path}/${earlier.id}` }}
        />
        <div className="actions">
          <button type="submit" className="primary" disabled={busy}>
            新建
          </button>
          <Link to={backPath}>取消</Link>
        </div>
      </form>
    </>
  );
}
