import { needsPerson } from '@green-fruit/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Candidates } from '../Candidates.tsx';
import { JumpButton } from '../JumpButton.tsx';
import { episodeShotsPath } from '../links.ts';
import { expiredCandidate } from '../NextSteps.tsx';
import { RetiredCandidates } from '../segment/RetiredCandidates.tsx';
import { Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { ShotTabs } from '../shot/ShotInspector.tsx';
import { ShotProvider, type ShotTab, useShot } from '../shot/ShotProvider.tsx';
import { ButtonLink } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';

/** 一个镜头：中间比较候选，右边写画面和台词、生成、看记录。 */
export function ShotPage() {
  const { id = '' } = useParams();
  const [tab, setTab] = useState<ShotTab>('content');
  return (
    <ShotProvider shotId={id} tab={tab} onTab={setTab}>
      <ShotView />
    </ShotProvider>
  );
}

function ShotView() {
  const { shot, jobs, running, paused, refresh } = useShot();
  useEnterWork(shot.work.id, shot.episode.id);
  return (
    <Workspace
      title={`镜头 ${shot.number}`}
      inspectorLabel="镜头的内容和生成"
      inspector={<ShotTabs />}
    >
      <div className="back">
        <Link to={episodeShotsPath(shot.episode.id)}>← {shot.episode.label}</Link>
      </div>
      <header className="page-header">
        <h1>镜头 {shot.number}</h1>
        <span className="muted">{shot.scene.label}</span>
        <nav className="page-actions" aria-label="前后镜头">
          {shot.previous && (
            <ButtonLink to={`/shots/${shot.previous.id}`} size="small" icon={ChevronLeft}>
              上一个：镜头 {shot.previous.number}
            </ButtonLink>
          )}
          {shot.next && (
            <ButtonLink
              to={`/shots/${shot.next.id}`}
              size="small"
              icon={ChevronRight}
              className="icon-end"
            >
              下一个：镜头 {shot.next.number}
            </ButtonLink>
          )}
        </nav>
      </header>
      <Reminders />
      <Candidates
        candidates={jobs.candidates}
        selection={jobs.selection}
        segmentId={shot.segment.id}
        expired={expiredCandidate(jobs)}
        running={running}
        paused={paused}
        onChanged={refresh}
      />
      <RetiredCandidates candidates={jobs.retired} segment={shot.segment} />
    </Workspace>
  );
}

/** 要人处理、但在右边没打开的标签里的事，在页面开头提醒。 */
function Reminders() {
  const { jobs } = useShot();
  const waiting = jobs.jobs.find(needsPerson);
  const reminders = [
    expiredCandidate(jobs) && {
      text: '内容改过，视频可能过期了。',
      action: '去看怎么处理',
      to: 'next',
    },
    waiting && { text: '有生成任务等你处理。', action: '去处理', to: `job-${waiting.id}` },
  ].filter((one) => one !== undefined);
  return reminders.map(({ text, action, to }) => (
    <Notice key={to} tone="warning">
      <div className="reminder">
        <p>{text}</p>
        <JumpButton to={to}>{action}</JumpButton>
      </div>
    </Notice>
  ));
}
