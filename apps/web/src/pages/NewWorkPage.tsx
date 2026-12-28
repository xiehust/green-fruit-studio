import {
  ASPECT_RATIO_LABELS,
  ASPECT_RATIOS,
  type AspectRatio,
  type NewWorkInput,
  type Work,
} from '@green-fruit/shared';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiFailure, api } from '../api.ts';
import { parseBudget } from '../budget.ts';
import { contains } from '../useVersionedForm.ts';
import { WorkFields, type WorkForm } from '../WorkFields.tsx';

export function NewWorkPage() {
  const navigate = useNavigate();
  // 这一页始终用同一个编号，没收到回答时再点一次也不会重复建。
  const [requestId] = useState(() => crypto.randomUUID());
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [form, setForm] = useState<WorkForm>({
    name: '',
    styleType: 'anime',
    styleDescription: '',
    budgetYuan: '',
  });
  const [problem, setProblem] = useState('');
  /** 之前那次其实已经建好，但内容和现在填的不同。 */
  const [earlier, setEarlier] = useState<Work | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const budget = parseBudget(form.budgetYuan);
    if ('problem' in budget) return setProblem(budget.problem);

    setBusy(true);
    setProblem('');
    const content = {
      name: form.name.trim(),
      aspectRatio,
      styleType: form.styleType,
      styleDescription: form.styleDescription.trim(),
      budgetLimitCents: budget.cents,
    };
    const body: NewWorkInput = { requestId, ...content };
    try {
      const work = await api<Work>('POST', '/api/works', { body });
      if (contains(work, content)) return await navigate(`/works/${work.id}`);
      setEarlier(work);
      setBusy(false);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(
        error.uncertain
          ? `不确定有没有建好，请再点一次“新建”，不会重复建：${error.message}`
          : `没有新建成功：${error.message}`,
      );
      setBusy(false);
    }
  }

  return (
    <>
      <h1>新建作品</h1>
      {/* 建好后会离开这一页，所以等待期间不接受输入，以免丢失。 */}
      <form className="card" onSubmit={submit} inert={busy}>
        <fieldset>
          <legend>画幅（建好后不能改）</legend>
          {ASPECT_RATIOS.map((ratio) => (
            <label key={ratio} className="choice">
              <input
                type="radio"
                name="aspectRatio"
                checked={aspectRatio === ratio}
                onChange={() => setAspectRatio(ratio)}
              />
              {ASPECT_RATIO_LABELS[ratio]}
            </label>
          ))}
        </fieldset>
        <WorkFields form={form} onChange={setForm} />
        {problem && (
          <p className="notice error" role="alert">
            {problem}
          </p>
        )}
        {earlier && (
          <div className="notice warning" role="alert">
            <p>
              之前那次其实已经建好了，但内容和你现在填的不同。现在填的还没有保存，请打开已建好的作品修改。
            </p>
            <a href={`/works/${earlier.id}`} target="_blank" rel="noreferrer">
              打开“{earlier.name}”
            </a>
          </div>
        )}
        <div className="actions">
          <button type="submit" className="primary" disabled={busy}>
            新建
          </button>
          <Link to="/works">取消</Link>
        </div>
      </form>
    </>
  );
}
