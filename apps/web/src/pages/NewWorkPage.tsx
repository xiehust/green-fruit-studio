import {
  ASPECT_RATIO_LABELS,
  ASPECT_RATIOS,
  type AspectRatio,
  type NewWorkInput,
  type Work,
} from '@green-fruit/shared';
import { RectangleHorizontal, RectangleVertical } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { parseBudget } from '../budget.ts';
import { CreateProblems } from '../Problems.tsx';
import { Page } from '../shell/Page.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { Segmented } from '../ui/Field.tsx';
import { useCreate } from '../useCreate.ts';
import { WorkFields, type WorkForm } from '../WorkFields.tsx';

const RATIO_ICONS = { '9:16': RectangleVertical, '16:9': RectangleHorizontal };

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
    <Page title="新建作品" narrow>
      {/* 建好后会离开这一页，所以等待期间不接受输入，以免丢失。 */}
      <form className="panel form" onSubmit={submit} inert={busy}>
        <Segmented
          label="画幅（建好后不能改）"
          value={aspectRatio}
          options={ASPECT_RATIOS.map((ratio) => ({
            value: ratio,
            label: ASPECT_RATIO_LABELS[ratio],
            icon: RATIO_ICONS[ratio],
          }))}
          onChange={setAspectRatio}
        />
        <WorkFields form={form} onChange={setForm} />
        <CreateProblems
          problem={problem}
          earlier={earlier && { name: earlier.name, path: `/works/${earlier.id}` }}
        />
        <div className="actions">
          <Button type="submit" variant="primary" disabled={busy}>
            新建
          </Button>
          <ButtonLink to="/works" variant="quiet">
            取消
          </ButtonLink>
        </div>
      </form>
    </Page>
  );
}
