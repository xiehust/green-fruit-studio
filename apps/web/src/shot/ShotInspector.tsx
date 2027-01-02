import { isPaidModel, needsPerson, type SegmentReference } from '@green-fruit/shared';
import { History, Lock, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { GeneratePanel } from '../generate/GeneratePanel.tsx';
import { JobCard } from '../JobCard.tsx';
import { cutPath } from '../links.ts';
import { ImageThumb } from '../MediaPlayer.tsx';
import { describeBoth } from '../money.ts';
import { expiredCandidate, NextSteps } from '../NextSteps.tsx';
import { ProblemList } from '../PreviewDetails.tsx';
import { PrevizTab } from '../previz/PrevizTab.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { CastFields, DetailFields, describeShot, MainFields } from '../ShotFields.tsx';
import { SegmentBox } from '../segment/SegmentBox.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { type TabItem, Tabs } from '../ui/Tabs.tsx';
import { BlockingFields } from './BlockingFields.tsx';
import { EnglishFields, useCameraNote } from './EnglishFields.tsx';
import { Lines } from './Lines.tsx';
import { referencePath } from './References.tsx';
import { NotRead, ShotProvider, type ShotTab, useShot } from './ShotProvider.tsx';

/**
 * 一个镜头的右边一栏：画面和台词、生成、记录。只要镜头编号，自己读取和保存。
 *
 * 只放内容，外面由页面给一个有滚动条的栏（例如 Workspace 的 inspector）。换镜头时，没保存的内容会不会
 * 先问，看镜头编号记在哪里：写在地址里（/shots/:id，或者 ?shot=）的，LeaveGuard 会问；只记在页面里的，
 * 换之前要自己调用 useConfirmLeave。
 */
export function ShotInspector({ shotId }: { shotId: string }) {
  const [tab, setTab] = useState<ShotTab>('content');
  return (
    <ShotProvider shotId={shotId} tab={tab} onTab={setTab}>
      <ShotTabs />
    </ShotProvider>
  );
}

/** 同一页里还有候选时用它，和候选放在同一个 ShotProvider 里。 */
export function ShotTabs() {
  const { jobs, preview, unsaved, running, paused, tab, openTab } = useShot();
  const { stale, isOutdated, refresh, shot } = useShot();
  const isMv = shot.work.kind === 'mv';
  const finished = useFinished(running.length + paused.length > 0, jobs?.candidates.length ?? 0);
  const waiting = jobs?.jobs.filter(needsPerson).length ?? 0;
  const tabs: TabItem<ShotTab>[] = [
    {
      value: 'content',
      label: isMv ? '画面' : '画面和台词',
      note: unsaved && <Dot text="，有没保存的改动" />,
      children: <ContentTab />,
    },
    { value: 'previz', label: '白模', children: <PrevizTab /> },
    {
      value: 'generate',
      label: '生成',
      note: jobs && expiredCandidate(jobs) && <Dot text="，视频可能过期了" />,
      children: <GenerateTab />,
    },
    {
      value: 'records',
      label: '记录',
      note: (
        <>
          {jobs && jobs.jobs.length > 0 && <span className="tab-note">{jobs.jobs.length}</span>}
          {waiting > 0 && <Dot text={`，有 ${waiting} 个等你处理`} />}
        </>
      ),
      children: <RecordsTab />,
    },
  ];
  return (
    <>
      <p className="visually-hidden" aria-live="polite">
        {finished}
      </p>
      <Tabs
        label="镜头的内容和生成"
        value={tab}
        onChange={openTab}
        tabs={tabs}
        notice={
          // 从来没有读到的，在要用它的地方写明。
          isOutdated ? (
            <div className="inspector-problem">
              <Outdated />
            </div>
          ) : (
            stale &&
            jobs &&
            preview && (
              <div className="inspector-problem">
                <RefreshProblem problem={stale} refresh={refresh} />
              </div>
            )
          )
        }
      />
    </>
  );
}

/** 分法在别处改过。换过去之后价格也不同，所以由人来点。 */
function Outdated() {
  const { shot, unsaved, renew, renewWithDraft } = useShot();
  return (
    <Notice tone="warning">
      <p>
        <strong>镜头 {shot.number} 的分法在别处改过了。</strong>
        这里显示的还是原来的，先不能生成。
        {unsaved && '你写的还没有保存，可以带到新的分法里接着改。'}
      </p>
      <div className="actions">
        <Button unlocked size="small" icon={RotateCw} onClick={unsaved ? renewWithDraft : renew}>
          {unsaved ? '换成最新的，写的都留着' : '换成最新的'}
        </Button>
        {unsaved && (
          <Button unlocked size="small" onClick={renew}>
            放弃没保存的，换成最新的
          </Button>
        )}
      </div>
    </Notice>
  );
}

/** 标签上的小圆点：里面有要看的事。 */
const Dot = ({ text }: { text: string }) => (
  <span className="tab-dot">
    <span className="visually-hidden">{text}</span>
  </span>
);

function ContentTab() {
  const { shot, characters, editor, unsaved, jobs, preview, reload } = useShot();
  const fields = { form: editor.form, onChange: editor.edit };
  const count = jobs?.candidates.length ?? 0;
  const cameraNote = useCameraNote();
  /** MV 唱的词在歌里，长短由切点定，也不合成一段。 */
  const isMv = shot.work.kind === 'mv';
  return (
    <>
      <Missing />
      <form
        id="content"
        tabIndex={-1}
        className="inspector-section"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        <MainFields {...fields} cameraNote={cameraNote} hasDuration={!isMv} />
        {isMv ? (
          <p className="hint">
            长短和谁在唱，在<Link to={cutPath(shot.episode.id, shot.id)}>“照歌切”</Link>
            里改。唱的词在歌里，这里不写台词。
          </p>
        ) : (
          <Lines />
        )}
        <CastFields {...fields} characters={characters} />
        <PlaceField references={preview?.references ?? []} isMv={isMv} />
        <DetailFields {...fields} />
        <EnglishFields />
        {count > 0 && (
          <p className="inspector-note">
            <History size={15} aria-hidden />
            改了会让已有的 {count} 个候选标为“可能过期”，不会自动重做。
          </p>
        )}
        <SaveSection editor={editor} describe={(saved) => describeShot(saved, characters)} />
      </form>
      {!isMv && <SegmentBox shot={shot} unsaved={unsaved} onChanged={reload} />}
      <BlockingFields />
    </>
  );
}

/**
 * 写好了却还不能生成的原因，例如造型没有定稿、镜头太短：左边写着“还不能生成”，点进来停在这里，要看得到缺什么。
 * 还没有写的一眼就看得出来，配音在台词旁边写，都不在这里说。
 */
function Missing() {
  const { shot, preview, jobs } = useShot();
  if (!preview || (shot.action === '' && shot.lines.length === 0)) return null;
  // 已经选用了在别处做好的，不用再生成。
  const selected = jobs?.candidates.find(({ jobId }) => jobId === jobs.selection?.jobId);
  if (selected?.imported) return null;
  const { problems, links } = preview;
  const isSpeech = (text: string) =>
    links.some((link) => link.text === text && link.kind === 'speech');
  const missing = problems.filter((problem) => !isSpeech(problem));
  if (missing.length === 0) return null;
  return (
    <div className="inspector-problem">
      <ProblemList problems={missing} links={links} shotId={shot.id} />
    </div>
  );
}

/** 镜头在哪里。地点属于这一场，在左边的列表里改。 */
function PlaceField({
  references,
  isMv,
}: {
  references: readonly SegmentReference[];
  isMv: boolean;
}) {
  const place = references.find(({ kind }) => kind === 'location');
  if (!place) return null;
  return (
    <div className="field">
      <span className="field-label">地点</span>
      <Link to={referencePath(place)} className="place-field">
        <ImageThumb imageId={place.images[0]?.id ?? null} />
        <span className="cut">{place.name}</span>
        {place.number === null ? (
          <Badge tone="warn">还没定稿</Badge>
        ) : (
          <Badge tone="ok" icon={Lock}>
            第 {place.number} 版
          </Badge>
        )}
      </Link>
      <p className="hint">
        {isMv ? '在“照歌切”里换地点。' : '地点跟着这一场走，在分镜页左边场的菜单里改。'}
      </p>
    </div>
  );
}

function GenerateTab() {
  const { shot, jobs, preview, models, running, paused, unsettled, unsaved, stale, read, openTab } =
    useShot();
  const { quoted, own, onPicked } = useShot();
  if (!jobs || !preview || !models) return <NotRead />;
  return (
    <>
      {unsaved && (
        <div className="inspector-problem">
          <Notice tone="warning">
            <p>有没保存的改动。这里检查和生成的都是上次保存的内容，请先保存。</p>
            <div className="actions">
              <Button size="small" onClick={() => openTab('content')}>
                回去保存
              </Button>
            </div>
          </Notice>
        </div>
      )}
      <NextSteps
        jobs={jobs}
        speaking={preview.speaking}
        isOpened={preview.opening?.isUsed === true}
        isPaid={models.some((model) => model.id === preview.videoModel && isPaidModel(model))}
        generating={running.length > 0}
        paused={paused[0]}
        unsettled={unsettled}
      />
      <GeneratePanel
        segmentId={shot.segment.id}
        shotId={shot.id}
        workId={shot.work.id}
        models={models}
        preview={preview}
        budget={jobs.budget}
        jobs={jobs.jobs}
        running={running}
        paused={paused}
        unsettled={unsettled}
        unsaved={unsaved}
        stale={stale}
        read={read}
        quoted={quoted}
        own={own}
        onPicked={onPicked}
      />
    </>
  );
}

function RecordsTab() {
  const { jobs, refresh } = useShot();
  if (!jobs) return <NotRead />;
  return (
    <Panel
      aria-label="这个镜头的生成记录"
      title="生成记录"
      note={`这个镜头一共${describeBoth(jobs.spending)}`}
    >
      {jobs.jobs.length === 0 ? (
        <p className="muted">还没有生成过。</p>
      ) : (
        jobs.jobs.map((job) => (
          <JobCard
            key={job.id}
            job={job}
            workerRunning={jobs.workerRunning}
            showResult={false}
            onChanged={refresh}
          />
        ))
      )}
    </Panel>
  );
}

/** 生成结束时念给读屏软件的一句话。看得见的人从候选里就能看到。 */
function useFinished(generating: boolean, candidates: number): string {
  const [text, setText] = useState('');
  const before = useRef({ generating, candidates });
  useEffect(() => {
    if (before.current.generating && !generating) {
      const isAdded = candidates > before.current.candidates;
      setText(isAdded ? `生成好了，现在有 ${candidates} 个候选` : '生成结束，没有得到新的候选');
    }
    if (generating) setText('');
    // 开始之前有几个，生成途中不更新，结束时才比得出来。
    if (!generating || !before.current.generating) before.current = { generating, candidates };
  }, [generating, candidates]);
  return text;
}
