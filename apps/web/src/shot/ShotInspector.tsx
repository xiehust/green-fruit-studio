import { BLOCKING_MAX_LENGTH, needsPerson } from '@green-fruit/shared';
import { useEffect, useRef, useState } from 'react';
import { GeneratePanel } from '../generate/GeneratePanel.tsx';
import { JobCard } from '../JobCard.tsx';
import { describeBoth } from '../money.ts';
import { expiredCandidate, NextSteps } from '../NextSteps.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { CastFields, DetailFields, describeShot, LineFields, MainFields } from '../ShotFields.tsx';
import { SegmentBox } from '../segment/SegmentBox.tsx';
import { Button } from '../ui/Button.tsx';
import { TextArea } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { type TabItem, Tabs } from '../ui/Tabs.tsx';
import { ShotProvider, type ShotTab, useShot } from './ShotProvider.tsx';
import { SpeechCard } from './Speech.tsx';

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
  const { jobs, unsaved, running, paused, stale, refresh, tab, openTab } = useShot();
  const finished = useFinished(running.length + paused.length > 0, jobs.candidates.length);
  const waiting = jobs.jobs.filter(needsPerson).length;
  const tabs: TabItem<ShotTab>[] = [
    {
      value: 'content',
      label: '画面和台词',
      note: unsaved && <Dot text="，有没保存的改动" />,
      children: <ContentTab />,
    },
    {
      value: 'generate',
      label: '生成',
      note: expiredCandidate(jobs) && <Dot text="，视频可能过期了" />,
      children: <GenerateTab />,
    },
    {
      value: 'records',
      label: '记录',
      note: (
        <>
          {jobs.jobs.length > 0 && <span className="tab-note">{jobs.jobs.length}</span>}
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
      <Tabs label="镜头的内容和生成" value={tab} onChange={openTab} tabs={tabs} />
      {stale && (
        <div className="inspector-problem">
          <RefreshProblem problem={stale} refresh={refresh} />
        </div>
      )}
    </>
  );
}

/** 标签上的小圆点：里面有要看的事。 */
const Dot = ({ text }: { text: string }) => (
  <span className="tab-dot">
    <span className="visually-hidden">{text}</span>
  </span>
);

function ContentTab() {
  const { shot, characters, editor, unsaved, jobs, stale, read, refresh, reload } = useShot();
  const fields = { form: editor.form, onChange: editor.edit };
  return (
    <>
      <form
        className="inspector-section"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        <MainFields {...fields} />
        <CastFields {...fields} characters={characters} />
        <LineFields {...fields} characters={characters} />
        <DetailFields {...fields} />
        <SaveSection editor={editor} describe={(saved) => describeShot(saved, characters)} />
      </form>
      <SegmentBox shot={shot} unsaved={unsaved} onChanged={reload} />
      <BlockingFields />
      {shot.lines.length > 0 && (
        <SpeechCard
          shot={shot}
          characters={characters}
          jobs={jobs}
          unsaved={unsaved}
          stale={stale !== ''}
          read={read}
          onChanged={refresh}
        />
      )}
    </>
  );
}

function BlockingFields() {
  const { blocking: editor, editor: shotEditor } = useShot();
  // 两人以上同场。不写站位的话，谁在哪边由模型决定，所以自动展开。
  const crowded = shotEditor.form.cast.length >= 2;
  return (
    <details
      className="inspector-section"
      open={crowded || editor.changed || editor.saved.blocking !== ''}
    >
      <summary>开场站位（可以留空，两人以上同场时建议填写）</summary>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void editor.save();
        }}
      >
        <TextArea
          label="开场站位"
          value={editor.form.blocking}
          onChange={(blocking) => editor.edit({ blocking })}
          maxLength={BLOCKING_MAX_LENGTH}
          rows={2}
          placeholder="例如：阿栀站在左侧朝右看，陆沉在右侧背对镜头，中间隔着一张长椅"
        />
        <SaveSection
          editor={editor}
          describe={({ blocking }) => [{ label: '开场站位', value: blocking }]}
        />
      </form>
    </details>
  );
}

function GenerateTab() {
  const { shot, jobs, preview, models, running, paused, unsettled, unsaved, stale, read, openTab } =
    useShot();
  const { quoted, onPicked } = useShot();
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
        generating={running.length > 0}
        paused={paused[0]}
        unsettled={unsettled}
        workId={shot.work.id}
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
        onPicked={onPicked}
      />
    </>
  );
}

function RecordsTab() {
  const { jobs, refresh } = useShot();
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
