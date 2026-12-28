import {
  ASPECT_RATIO_LABELS,
  ASPECT_RATIOS,
  type AspectRatio,
  type NewWorkInput,
  type Work,
} from '@green-fruit/shared';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { parseBudget } from '../budget.ts';
import { CreateProblems } from '../CreateProblems.tsx';
import { useCreate } from '../useCreate.ts';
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
  const { create, busy, problem, setProblem, earlier } = useCreate<Work>('/api/works', {
    ...form,
    aspectRatio,
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const budget = parseBudget(form.budgetYuan);
    if ('problem' in budget) return setProblem(budget.problem);
    const content: Omit<NewWorkInput, 'requestId'> = {
      name: form.name.trim(),
      aspectRatio,
      styleType: form.styleType,
      styleDescription: form.styleDescription.trim(),
      budgetLimitCents: budget.cents,
    };
    const work = await create(content);
    if (work) await navigate(`/works/${work.id}`);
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
        <CreateProblems
          problem={problem}
          earlier={earlier && { name: earlier.name, path: `/works/${earlier.id}` }}
        />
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
