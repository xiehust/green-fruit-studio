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
import { WorkFields, type WorkForm } from '../WorkFields.tsx';

export function NewWorkPage() {
  const navigate = useNavigate();
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [form, setForm] = useState<WorkForm>({
    name: '',
    styleType: 'anime',
    styleDescription: '',
    budgetYuan: '',
  });
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const budget = parseBudget(form.budgetYuan);
    if ('problem' in budget) return setProblem(budget.problem);

    setBusy(true);
    setProblem('');
    const body: NewWorkInput = {
      name: form.name,
      aspectRatio,
      styleType: form.styleType,
      styleDescription: form.styleDescription,
      budgetLimitCents: budget.cents,
    };
    try {
      const work = await api<Work>('POST', '/api/works', { body });
      await navigate(`/works/${work.id}`);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(`没有新建成功：${error.message}`);
      setBusy(false);
    }
  }

  return (
    <>
      <h1>新建作品</h1>
      <form className="card" onSubmit={submit}>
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
