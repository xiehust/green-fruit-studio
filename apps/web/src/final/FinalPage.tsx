import {
  CAPTION_PLACE_LABELS,
  CAPTION_SIZE_LABELS,
  type EpisodeTimeline,
  type FinalCut,
  type FinalSettings,
  type FinalView,
  type Music,
  planFinal,
  shotCutOf,
} from '@green-fruit/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { EpisodePreview } from '../preview/EpisodePreview.tsx';
import type { PreviewPlayer } from '../preview/player.ts';
import { clock } from '../preview/words.ts';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Page, Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { Tabs } from '../ui/Tabs.tsx';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { CaptionPanel } from './CaptionPanel.tsx';
import { Gaps } from './Gaps.tsx';
import { MusicPanel } from './MusicPanel.tsx';
import { ShotCutPanel } from './ShotCutPanel.tsx';
import './final.css';

/** 成片页：把一集从头看一遍，裁切、配上字幕和音乐。看到和听到的就是导出来的样子。 */
export function FinalPage() {
  const { id = '' } = useParams();
  const url = `/api/episodes/${encodeURIComponent(id)}/final`;
  const { state, reload } = useLoad<FinalView>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(view) => <FinalEditor key={view.cut.episodeId} loaded={view} url={url} />}
    </LoadedView>
  );
}

type TabName = 'shot' | 'captions' | 'music';

const toForm = ({ episodeId, version, saveId, ...settings }: FinalCut): FinalSettings => settings;

function toChanges(form: FinalSettings, saved: FinalCut) {
  const changed = Object.entries(form).filter(
    ([field, value]) =>
      JSON.stringify(value) !== JSON.stringify(saved[field as keyof FinalSettings]),
  );
  return { changes: Object.fromEntries(changed) };
}

const onOff = (is: boolean) => (is ? '打开' : '关闭');
/** 冲突时说明哪里不一样。 */
function describe(cut: FinalCut, { shots }: EpisodeTimeline, musics: readonly Music[]) {
  const { captions, music, fadesIn, fadesOut, labeled } = cut;
  const seconds = (ms: number) => `${ms / 1000} 秒`;
  const cuts = shots.flatMap((shot) => {
    const own = shotCutOf(cut.shots, shot);
    if (!own || (own.headMs === 0 && own.tailMs === 0 && !own.ownSound)) return [];
    const sound = own.ownSound ? '，放视频自己的声音' : '';
    return `镜头 ${shot.number} 裁掉开头 ${seconds(own.headMs)}、结尾 ${seconds(own.tailMs)}${sound}`;
  });
  return [
    { label: '裁切', value: cuts.join('；') || '没有' },
    {
      label: '字幕',
      value: captions.shown
        ? `${CAPTION_SIZE_LABELS[captions.size]}，${CAPTION_PLACE_LABELS[captions.place]}`
        : '不显示',
    },
    {
      label: '音乐',
      value: music
        ? `${musics.find((one) => one.id === music.musicId)?.name ?? '已经删掉的音乐'}，从 ${clock(music.fromMs)} 开始，音量 ${music.volume}%，说话时变小${onOff(music.ducks)}，结尾渐弱${onOff(music.fadesOut)}`
        : '没有',
    },
    { label: '开头渐入', value: onOff(fadesIn) },
    { label: '结尾渐出', value: onOff(fadesOut) },
    { label: '标明“AI 生成”', value: onOff(labeled) },
  ];
}

function FinalEditor({ loaded, url }: { loaded: FinalView; url: string }) {
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  const { timeline, musics } = latest;
  const { episodeId, workId } = timeline;
  useEnterWork(workId, episodeId);
  useKeepFresh(
    read,
    changesInEpisode(workId, episodeId, 'final', 'works', 'settings', 'shots', 'jobs', 'choices'),
    { loaded },
  );
  const editor = useVersionedForm<FinalCut, FinalSettings>({
    loaded: loaded.cut,
    toForm,
    toChanges,
    send: (body) => api('PATCH', `/api/episodes/${episodeId}/final-cut`, { body }),
  });
  // 在别处改过、这里没有写到一半的，直接换成最新的。
  useEffect(() => editor.adopt(latest.cut));
  const { form, edit } = editor;
  const plan = useMemo(() => planFinal(timeline, form, musics), [timeline, form, musics]);

  const [tab, setTab] = useState<TabName>('shot');
  const [chosenId, setChosenId] = useState<string | null>(timeline.shots[0]?.shotId ?? null);
  const player = useRef<PreviewPlayer | null>(null);
  const shotIndex = Math.max(
    0,
    timeline.shots.findIndex(({ shotId }) => shotId === chosenId),
  );
  const shot = timeline.shots[shotIndex];

  if (!shot) {
    return (
      <Page title="成片">
        <p>这一集还没有镜头。先在“剧本”或“分镜”里建好，再来这里。</p>
      </Page>
    );
  }
  const change = (changes: Partial<FinalSettings>) => edit({ ...form, ...changes });
  return (
    <div className="workspace final-workspace">
      <Workspace
        title={`成片 · ${timeline.label}`}
        inspectorLabel="成片的设置"
        inspector={
          <form
            className="final-settings"
            onSubmit={(event) => {
              event.preventDefault();
              void editor.save();
            }}
          >
            <Tabs
              label="成片的设置"
              value={tab}
              onChange={setTab}
              tabs={[
                {
                  value: 'shot',
                  label: `镜头 ${shot.number}`,
                  children: (
                    <ShotCutPanel
                      shots={timeline.shots}
                      index={shotIndex}
                      cuts={form.shots}
                      onChange={(shots) => change({ shots })}
                      player={player}
                    />
                  ),
                },
                {
                  value: 'captions',
                  label: '字幕和画面',
                  children: <CaptionPanel form={form} onChange={change} />,
                },
                {
                  value: 'music',
                  label: '音乐',
                  children: (
                    <MusicPanel
                      workId={workId}
                      musics={musics}
                      music={form.music}
                      durationMs={plan.timeline.durationMs}
                      onChange={(music) => change({ music })}
                      refresh={refresh}
                    />
                  ),
                },
              ]}
            />
            <SaveSection editor={editor} describe={(cut) => describe(cut, timeline, musics)} />
          </form>
        }
      >
        <header className="final-header">
          <h1>{timeline.label}</h1>
          <span className="muted">
            {timeline.shots.length} 个镜头，共 {clock(plan.timeline.durationMs)}
          </span>
        </header>
        <p className="muted">现在可以看、可以调，还不能导出。导出成 MP4 做好之后，会放在这一页。</p>
        <RefreshProblem problem={problem} refresh={refresh} />
        <Gaps shots={timeline.shots} cuts={form.shots} />
        <EpisodePreview
          episodeId={episodeId}
          currentShotId={shot.shotId}
          onShotChange={(next) => {
            setChosenId(next);
            setTab('shot');
          }}
          variant="final"
          plan={plan}
          revision={JSON.stringify(form)}
          onPlayer={(next) => {
            player.current = next;
          }}
        />
      </Workspace>
    </div>
  );
}
