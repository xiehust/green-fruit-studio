import { ASPECT_RATIO_LABELS, STYLE_TYPE_LABELS, type Work } from '@green-fruit/shared';
import { useParams } from 'react-router';
import { api } from '../api.ts';
import { budgetToInput, formatBudget, parseBudget } from '../budget.ts';
import { LoadedView } from '../LoadedView.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Page } from '../shell/Page.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { WorkFields, type WorkForm } from '../WorkFields.tsx';
import { WorkTabs } from '../WorkTabs.tsx';

export function EditWorkPage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<Work>(`/api/works/${encodeURIComponent(id)}`);
  return (
    <LoadedView state={state} reload={reload}>
      {(work) => <WorkEditor key={work.id} loaded={work} />}
    </LoadedView>
  );
}

const toForm = (work: Work): WorkForm => ({
  name: work.name,
  styleType: work.styleType,
  styleDescription: work.styleDescription,
  budgetYuan: budgetToInput(work.budgetLimitCents),
});

/** 只提交改过的字段。 */
function toChanges(form: WorkForm, saved: Work) {
  const budget = parseBudget(form.budgetYuan);
  if ('problem' in budget) return budget;
  const next = {
    name: form.name.trim(),
    styleType: form.styleType,
    styleDescription: form.styleDescription.trim(),
    budgetLimitCents: budget.cents,
  };
  const changed = Object.entries(next).filter(
    ([field, value]) => value !== saved[field as keyof Work],
  );
  return { changes: Object.fromEntries(changed) };
}

const describe = (work: Work) => [
  { label: '名称', value: work.name },
  { label: '画风类型', value: STYLE_TYPE_LABELS[work.styleType] },
  { label: '画风描述', value: work.styleDescription },
  { label: '预算上限', value: formatBudget(work.budgetLimitCents) },
];

function WorkEditor({ loaded }: { loaded: Work }) {
  const editor = useVersionedForm<Work, WorkForm>({
    loaded,
    toForm,
    toChanges,
    send: (body) => api('PATCH', `/api/works/${loaded.id}`, { body }),
  });
  return (
    <Page title={editor.saved.name}>
      <WorkTabs workId={loaded.id} />
      {editor.saved.budgetLimitCents === null && (
        <Notice tone="warning">
          <p>
            还没有设置预算上限。现在可以先写内容，但要设置之后才能生成配音和视频。请在下面的“预算上限”里填写。
          </p>
        </Notice>
      )}
      <form
        className="panel form"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        <p>
          画幅：{ASPECT_RATIO_LABELS[loaded.aspectRatio]}
          <span className="muted">（建好后不能改）</span>
        </p>
        <WorkFields form={editor.form} onChange={editor.edit} />
        <SaveSection editor={editor} describe={describe} />
      </form>
    </Page>
  );
}
