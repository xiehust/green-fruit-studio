import { isHeld, needsPerson } from '@green-fruit/shared';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { JumpButton } from '../JumpButton.tsx';
import { expiredCandidate } from '../NextSteps.tsx';
import { Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { Compare, type CompareChoices } from '../shot/Compare.tsx';
import { useEpisodeShots } from '../shot/EpisodeShots.tsx';
import { ShotTabs } from '../shot/ShotInspector.tsx';
import { NotRead, ShotProvider, type ShotTab, useJobs, useShot } from '../shot/ShotProvider.tsx';
import type { SyncPlayer } from '../shot/sync-player.ts';
import { useSize } from '../shot/useSize.ts';
import { useSyncPlayer } from '../shot/useSyncPlayer.ts';
import { Notice } from '../ui/Notice.tsx';

/** 分镜页：左边是这一集的镜头，中间比较候选并选用，右边写画面和台词、生成、看记录。 */
export function ShotPage() {
  const { id = '' } = useParams();
  const [tab, setTab] = useState<ShotTab>('content');
  const [choices, setChoices] = useState<CompareChoices>({
    view: 'side',
    captions: true,
    muted: false,
  });
  const player = useSyncPlayer();
  return (
    <ShotProvider shotId={id} tab={tab} onTab={setTab}>
      <ShotView player={player} choices={choices} onChoices={setChoices} />
    </ShotProvider>
  );
}

function ShotView({
  player,
  choices,
  onChoices,
}: {
  player: SyncPlayer;
  choices: CompareChoices;
  onChoices: (choices: CompareChoices) => void;
}) {
  const { shot, jobs, isLeaving, reload } = useShot();
  // 在左边合成了一段，这里的段和候选也跟着换。
  const { regrouped } = useEpisodeShots();
  const seen = useRef(regrouped);
  useEffect(() => {
    if (seen.current === regrouped) return;
    seen.current = regrouped;
    reload();
  }, [regrouped, reload]);
  useEnterWork(shot.work.id, shot.episode.id);
  const main = useRef<HTMLDivElement>(null);
  const room = useSize(main);
  return (
    <Workspace
      title={`镜头 ${shot.number}`}
      inspectorLabel="镜头的内容和生成"
      inspector={<ShotTabs />}
      mainRef={main}
      inert={isLeaving}
    >
      {!jobs && (
        <>
          <h1>镜头 {shot.number}</h1>
          <NotRead />
        </>
      )}
      {jobs && room && (
        <Compare
          reminders={<Reminders />}
          room={room}
          player={player}
          choices={choices}
          onChoices={onChoices}
        />
      )}
    </Workspace>
  );
}

/** 要人处理、但在右边没打开的标签里的事，在页面开头提醒。 */
function Reminders() {
  const jobs = useJobs();
  // 停下、还没有交出去的视频，候选那里已经写明怎么办，不重复。
  const waiting = jobs.jobs.find((job) => needsPerson(job) && !isHeld(job));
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
