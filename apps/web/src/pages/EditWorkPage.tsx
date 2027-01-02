import {
  ASPECT_RATIO_LABELS,
  SPEAKING_LABELS,
  SPEAKINGS,
  type Speaking,
  STYLE_TYPE_LABELS,
  VIDEO_MODE_LABELS,
  type VideoMode,
  type VideoModelOption,
  type Work,
} from '@green-fruit/shared';
import { Archive } from 'lucide-react';
import { useEffect } from 'react';
import { useParams } from 'react-router';
import { api } from '../api.ts';
import { archiveWorks } from '../archive/actions.ts';
import { budgetToInput, formatBudget, parseBudget } from '../budget.ts';
import { VideoDefaults } from '../generate/VideoDefaults.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Page } from '../shell/Page.tsx';
import { Button } from '../ui/Button.tsx';
import { Segmented, Switch } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { useAction } from '../useAction.ts';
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
  fillsSound: boolean;
  speaking: Speaking;
}

const toForm = (work: Work): EditForm => ({
  name: work.name,
  styleType: work.styleType,
  styleDescription: work.styleDescription,
  budgetYuan: budgetToInput(work.budgetLimitCents),
  videoModel: work.videoModel,
  videoMode: work.videoMode,
  fillsSound: work.fillsSound,
  speaking: work.speaking,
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
    fillsSound: form.fillsSound,
    speaking: form.speaking,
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
  { label: '台词怎么拍', value: SPEAKING_LABELS[work.speaking] },
  { label: '拍好自动补现场声', value: work.fillsSound ? '打开' : '关闭' },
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
      {editor.saved.budgetLimitCents === null && editor.saved.archivedAt === null && (
        <Notice tone="info">
          <p>
            没有设置预算上限。用自己的机器和模拟的不收费，不用设，直接就能生成；要用收费的模型，先在下面的“预算上限”里填写。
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
        <Segmented
          label="台词怎么拍"
          value={editor.form.speaking}
          options={SPEAKINGS.map((value) => ({ value, label: SPEAKING_LABELS[value] }))}
          onChange={(speaking) => editor.edit({ ...editor.form, speaking })}
          hint="只对自部署的原版 H3 有用。照标准音说：不用先配音，画面和声音一次拍出来，要有每个角色定稿的标准音和英文的拍摄说明；还差东西、配音又配好了的，先照配音拍。照配音拍：先配音，视频照着它对口型。单个镜头能另选。"
        />
        <div className="field">
          <Switch
            checked={editor.form.fillsSound}
            onChange={(fillsSound) => editor.edit({ ...editor.form, fillsSound })}
          >
            视频拍好自动补现场声
          </Switch>
          <p className="hint">
            只有自部署 H3
            拍的、有台词、写了英文声音的才补。每段会再用你的机器一次，比拍一段快一些。一段拍了几个的，选用之后才补。平常不打开，在成片页的“声音”里补。
          </p>
        </div>
        <SaveSection editor={editor} describe={(work) => describe(work, models)} />
      </form>
      {editor.saved.archivedAt === null && <ArchiveSection workId={loaded.id} />}
    </Page>
  );
}

/** 不做了的归档。随时能取回来，所以点了就归档，不再问。归档之后上面那一条写着还有什么没完，也在那里取回来。 */
function ArchiveSection({ workId }: { workId: string }) {
  const { run, busy, problem } = useAction();
  return (
    <section className="panel form" aria-label="归档">
      <h2>归档</h2>
      <p className="muted">
        不做了就归档：首页不再出现，内容都留着，只能看不能改，随时能取回来。要删除，先归档。
      </p>
      <Problem text={problem} />
      <div className="actions">
        <Button
          icon={Archive}
          disabled={busy}
          onClick={() => void run('归档', () => archiveWorks([workId]))}
        >
          归档这部作品
        </Button>
      </div>
    </section>
  );
}
