import {
  ASPECT_RATIO_LABELS,
  ASPECT_RATIOS,
  type AspectRatio,
  type NewWorkInput,
  type Work,
  type WorkKind,
} from '@green-fruit/shared';
import {
  BookOpen,
  ChevronRight,
  Clock,
  Music,
  RectangleHorizontal,
  RectangleVertical,
  Sparkles,
  Upload,
} from 'lucide-react';
import { type FormEvent, Fragment, useState } from 'react';
import { useNavigate } from 'react-router';
import { parseBudget } from '../budget.ts';
import { musicPath, UPLOAD_ID } from '../links.ts';
import { CreateProblems } from '../Problems.tsx';
import { Page } from '../shell/Page.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { Segmented } from '../ui/Field.tsx';
import { PickCards } from '../ui/PickCards.tsx';
import { useCreate } from '../useCreate.ts';
import { WorkFields, type WorkForm } from '../WorkFields.tsx';

const RATIO_ICONS = { '9:16': RectangleVertical, '16:9': RectangleHorizontal };
/** 没有动过画幅时，各照平常的来：漫剧在手机上看，MV 横着看。 */
const USUAL_RATIO: Record<WorkKind, AspectRatio> = { series: '9:16', mv: '16:9' };

/** 歌从哪里来，只决定建好之后先去哪里。 */
type SongFrom = 'here' | 'upload' | 'later';
const GO_ON: Record<SongFrom, string> = {
  here: '建好，去写歌词',
  upload: '建好，去上传歌',
  later: '建好',
};

export function NewWorkPage() {
  const navigate = useNavigate();
  const [kind, setKind] = useState<WorkKind>('series');
  const [picked, setPicked] = useState<AspectRatio | null>(null);
  const aspectRatio = picked ?? USUAL_RATIO[kind];
  const [songFrom, setSongFrom] = useState<SongFrom>('here');
  const [form, setForm] = useState<WorkForm>({
    name: '',
    styleType: 'anime',
    styleDescription: '',
    budgetYuan: '',
  });
  const { create, busy, problem, setProblem, earlier } = useCreate<Work>('/api/works', {
    ...form,
    kind,
    aspectRatio,
  });
  const isMv = kind === 'mv';

  async function submit(event: FormEvent) {
    event.preventDefault();
    const budget = parseBudget(form.budgetYuan);
    if ('problem' in budget) return setProblem(budget.problem);
    const content: Omit<NewWorkInput, 'requestId'> = {
      name: form.name.trim(),
      kind,
      aspectRatio,
      styleType: form.styleType,
      styleDescription: form.styleDescription.trim(),
      budgetLimitCents: budget.cents,
    };
    const work = await create(content);
    if (!work) return;
    const song = `${musicPath(work.id)}${songFrom === 'upload' ? `#${UPLOAD_ID}` : ''}`;
    await navigate(isMv && songFrom !== 'later' ? song : `/works/${work.id}`);
  }

  return (
    <Page title="新建作品">
      {/* 建好后会离开这一页，所以等待期间不接受输入，以免丢失。 */}
      <form className="panel form new-work" onSubmit={submit} inert={busy}>
        <PickCards<WorkKind>
          large
          label="要做什么"
          hint="两种的步骤不一样，建好以后不能换。"
          value={kind}
          options={[
            {
              value: 'series',
              title: '漫剧',
              icon: BookOpen,
              children: (
                <>
                  跟着剧本走：镜头多长，看台词念多久。
                  <StepNames names={['剧本', '设定', '分镜', '成片']} />
                </>
              ),
            },
            {
              value: 'mv',
              title: 'MV',
              icon: Music,
              children: (
                <>
                  跟着歌走：歌有多长，片子就多长，镜头在里面切。
                  <StepNames names={['歌', '照歌切', '设定', '拍', '成片']} />
                </>
              ),
            },
          ]}
          onChange={setKind}
        />
        <Segmented
          label="画幅（建好后不能改）"
          value={aspectRatio}
          options={ASPECT_RATIOS.map((ratio) => ({
            value: ratio,
            label: ASPECT_RATIO_LABELS[ratio],
            icon: RATIO_ICONS[ratio],
          }))}
          onChange={setPicked}
        />
        <WorkFields form={form} onChange={setForm} />
        {isMv && (
          <PickCards<SongFrom>
            label="歌从哪里来"
            value={songFrom}
            options={[
              {
                value: 'here',
                title: '在这里出',
                icon: Sparkles,
                children: '写好歌词和风格，一次出几首，听过选一首。用你自己的机器，不收费。',
              },
              {
                value: 'upload',
                title: '上传现成的',
                icon: Upload,
                children: '歌和歌词一起给。之后照样分出人声，对好每一句的时间。',
              },
              {
                value: 'later',
                title: '以后再说',
                icon: Clock,
                children: '先写词，或者先让 agent 帮你起草。',
              },
            ]}
            onChange={setSongFrom}
          />
        )}
        <CreateProblems
          problem={problem}
          earlier={earlier && { name: earlier.name, path: `/works/${earlier.id}` }}
        />
        <div className="actions">
          <Button type="submit" variant="primary" disabled={busy}>
            {isMv ? GO_ON[songFrom] : '新建'}
          </Button>
          <ButtonLink to="/works" variant="quiet">
            取消
          </ButtonLink>
        </div>
      </form>
    </Page>
  );
}

const StepNames = ({ names }: { names: readonly string[] }) => (
  <span className="pick-steps">
    {names.map((name, index) => (
      <Fragment key={name}>
        {index > 0 && <ChevronRight size={12} aria-hidden />}
        <b>{name}</b>
      </Fragment>
    ))}
  </span>
);
