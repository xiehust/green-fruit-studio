import {
  ASPECT_RATIO_LABELS,
  STYLE_TYPE_LABELS,
  VIDEO_MODE_LABELS,
  type VideoMode,
  type VideoModelOption,
  type Work,
} from '@green-fruit/shared';
import { useEffect } from 'react';
import { useParams } from 'react-router';
import { api } from '../api.ts';
import { budgetToInput, formatBudget, parseBudget } from '../budget.ts';
import { VideoDefaults } from '../generate/VideoDefaults.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Page } from '../shell/Page.tsx';
import { Notice } from '../ui/Notice.tsx';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { WorkFields, type WorkForm } from '../WorkFields.tsx';
import { WorkTabs } from '../WorkTabs.tsx';

export function EditWorkPage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<Work>(`/api/works/${encodeURIComponent(id)}`);
  return (
    <LoadedView state={state} reload={reload}>
      {(work) => <WithModels key={work.id} work={work} />}
    </LoadedView>
  );
}

interface EditForm extends WorkForm {
  videoModel: string;
  videoMode: VideoMode;
}

const toForm = (work: Work): EditForm => ({
  name: work.name,
  styleType: work.styleType,
  styleDescription: work.styleDescription,
  budgetYuan: budgetToInput(work.budgetLimitCents),
  videoModel: work.videoModel,
  videoMode: work.videoMode,
});

/** 只提交改过的字段。 */
function toChanges(form: EditForm, saved: Work) {
  const budget = parseBudget(form.budgetYuan);
  if ('problem' in budget) return budget;
  const next = {
    name: form.name.trim(),
    styleType: form.styleType,
    styleDescription: form.styleDescription.trim(),
    budgetLimitCents: budget.cents,
    videoModel: form.videoModel,
    videoMode: form.videoMode,
  };
  const changed = Object.entries(next).filter(
    ([field, value]) => value !== saved[field as keyof Work],
  );
  return { changes: Object.fromEntries(changed) };
}

const describe = (work: Work, models: VideoModelOption[]) => [
  { label: '名称', value: work.name },
  { label: '画风类型', value: STYLE_TYPE_LABELS[work.styleType] },
  { label: '画风描述', value: work.styleDescription },
  { label: '预算上限', value: formatBudget(work.budgetLimitCents) },
  {
    label: '默认的视频模型',
    value: models.find(({ id }) => id === work.videoModel)?.label ?? '已经没有的模型',
  },
  { label: '默认的生成方式', value: VIDEO_MODE_LABELS[work.videoMode] },
];

function WithModels({ work }: { work: Work }) {
  const { state, reload } = useLoad<VideoModelOption[]>('/api/video-models');
  return (
    <LoadedView state={state} reload={reload}>
      {(models) => <WorkEditor loaded={work} models={models} />}
    </LoadedView>
  );
}

function WorkEditor({ loaded, models }: { loaded: Work; models: VideoModelOption[] }) {
  const url = `/api/works/${loaded.id}`;
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  useKeepFresh(read, changesInWork(loaded.id, 'works'), { loaded });
  const editor = useVersionedForm<Work, EditForm>({
    loaded,
    toForm,
    toChanges,
    send: (body) => api('PATCH', url, { body }),
  });
  // 在别处改过、这里没有写到一半的，直接换成最新的。
  useEffect(() => editor.adopt(latest));
  return (
    <Page title={editor.saved.name}>
      <WorkTabs workId={loaded.id} />
      <RefreshProblem problem={problem} refresh={refresh} />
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
        <WorkFields
          form={editor.form}
          onChange={(form) => editor.edit({ ...editor.form, ...form })}
        />
        <VideoDefaults
          workId={loaded.id}
          limitCents={editor.saved.budgetLimitCents}
          savedModel={editor.saved.videoModel}
          models={models}
          videoModel={editor.form.videoModel}
          videoMode={editor.form.videoMode}
          onChange={(change) => editor.edit({ ...editor.form, ...change })}
        />
        <SaveSection editor={editor} describe={(work) => describe(work, models)} />
      </form>
    </Page>
  );
}
