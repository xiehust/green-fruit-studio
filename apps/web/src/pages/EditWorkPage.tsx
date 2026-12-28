import {
  ASPECT_RATIO_LABELS,
  STYLE_TYPE_LABELS,
  type Work,
  type WorkChanges,
} from '@green-fruit/shared';
import { type FormEvent, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { budgetToInput, formatBudget, parseBudget } from '../budget.ts';
import { LoadedView } from '../LoadedView.tsx';
import { useLoad } from '../useLoad.ts';
import { WorkFields, type WorkForm } from '../WorkFields.tsx';

export function EditWorkPage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<Work>(`/api/works/${encodeURIComponent(id)}`);
  return (
    <>
      <p>
        <Link to="/works">← 全部作品</Link>
      </p>
      <LoadedView state={state} reload={reload}>
        {(work) => <WorkEditor key={work.id} loaded={work} />}
      </LoadedView>
    </>
  );
}

const toForm = (work: Work): WorkForm => ({
  name: work.name,
  styleType: work.styleType,
  styleDescription: work.styleDescription,
  budgetYuan: budgetToInput(work.budgetLimitCents),
});

const FIELD_LABELS: Record<keyof WorkForm, string> = {
  name: '名称',
  styleType: '画风类型',
  styleDescription: '画风描述',
  budgetYuan: '预算上限',
};
const FIELDS = Object.keys(FIELD_LABELS) as (keyof WorkForm)[];

function displayField(work: Work, field: keyof WorkForm): string {
  if (field === 'styleType') return STYLE_TYPE_LABELS[work.styleType];
  if (field === 'budgetYuan') return formatBudget(work.budgetLimitCents);
  return work[field] || '（空）';
}

/** 用户改过的字段保留输入，没改过的换成最新内容。 */
function rebase(form: WorkForm, saved: Work, latest: Work): WorkForm {
  const before = toForm(saved);
  const after = toForm(latest);
  const pick = <K extends keyof WorkForm>(field: K): WorkForm[K] =>
    form[field] === before[field] ? after[field] : form[field];
  return {
    name: pick('name'),
    styleType: pick('styleType'),
    styleDescription: pick('styleDescription'),
    budgetYuan: pick('budgetYuan'),
  };
}

function WorkEditor({ loaded }: { loaded: Work }) {
  /** 服务器上已知的内容，保存时用它的版本号。 */
  const [saved, setSaved] = useState(loaded);
  const [form, setForm] = useState(() => toForm(loaded));
  /** 别人先改过时，服务器上的最新内容。处理之前不能保存。 */
  const [conflict, setConflict] = useState<Work | null>(null);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const original = toForm(saved);
  const changed = FIELDS.some((field) => form[field] !== original[field]);

  function edit(next: WorkForm) {
    setForm(next);
    setMessage(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const budget = parseBudget(form.budgetYuan);
    if ('problem' in budget) return setMessage({ kind: 'error', text: budget.problem });

    // 只提交改过的字段。
    const body: WorkChanges = { version: saved.version };
    if (form.name !== original.name) body.name = form.name;
    if (form.styleType !== original.styleType) body.styleType = form.styleType;
    if (form.styleDescription !== original.styleDescription) {
      body.styleDescription = form.styleDescription;
    }
    if (budget.cents !== saved.budgetLimitCents) body.budgetLimitCents = budget.cents;

    setBusy(true);
    setMessage(null);
    try {
      const work = await api<Work>('PATCH', `/api/works/${saved.id}`, { body });
      setSaved(work);
      setForm(toForm(work));
      setMessage({ kind: 'success', text: '已保存' });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.latest) {
        setConflict(error.latest);
      } else if (error.code === 'not_signed_in') {
        // 不跳到登录页，否则输入会丢失。
        setMessage({
          kind: 'error',
          text: '登录已失效，还没有保存。请在新标签页登录后，回到这里再保存。',
        });
      } else {
        setMessage({ kind: 'error', text: `没有保存，你的输入还在：${error.message}` });
      }
    } finally {
      setBusy(false);
    }
  }

  function resolveConflict(latest: Work, keepInput: boolean) {
    setForm(keepInput ? rebase(form, saved, latest) : toForm(latest));
    setSaved(latest);
    setConflict(null);
    setMessage(null);
  }

  return (
    <>
      <h1>{saved.name}</h1>
      <form className="card" onSubmit={save}>
        <p>
          画幅：{ASPECT_RATIO_LABELS[saved.aspectRatio]}
          <span className="muted">（建好后不能改）</span>
        </p>
        <WorkFields form={form} onChange={edit} />

        {conflict && (
          <div className="notice warning" role="alert">
            <p>
              <strong>别人刚改过这部作品，你的修改还没有保存。</strong>你的输入还在上面的表单里。
            </p>
            <p>最新内容里与你看到的不同的地方：</p>
            <ul>
              {FIELDS.filter((field) => toForm(conflict)[field] !== original[field]).map(
                (field) => (
                  <li key={field}>
                    {FIELD_LABELS[field]}：{displayField(conflict, field)}
                  </li>
                ),
              )}
            </ul>
            <div className="actions">
              <button type="button" onClick={() => resolveConflict(conflict, true)}>
                保留我的修改，继续编辑
              </button>
              <button type="button" onClick={() => resolveConflict(conflict, false)}>
                放弃我的修改，使用最新内容
              </button>
            </div>
          </div>
        )}
        {message && (
          <p
            className={`notice ${message.kind}`}
            role={message.kind === 'error' ? 'alert' : 'status'}
          >
            {message.text}
          </p>
        )}
        <div className="actions">
          <button
            type="submit"
            className="primary"
            disabled={busy || !changed || conflict !== null}
          >
            保存
          </button>
          {changed && !conflict && <span className="muted">有未保存的修改</span>}
        </div>
      </form>
    </>
  );
}
