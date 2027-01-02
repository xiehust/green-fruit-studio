import {
  applyVoices,
  carryLyrics,
  describeFinal,
  type FinalCut,
  type FinalSettings,
  type FinalView,
  fillLyrics,
  isSong,
  lyricsFrom,
  planFinal,
} from '@green-fruit/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { cutPath } from '../links.ts';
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
import { ExportPanel } from './ExportPanel.tsx';
import { Gaps } from './Gaps.tsx';
import { LyricsPanel } from './LyricsPanel.tsx';
import { MusicPanel } from './MusicPanel.tsx';
import { ShotCutPanel } from './ShotCutPanel.tsx';
import { SoundPanel } from './SoundPanel.tsx';
import { TitlesPanel } from './TitlesPanel.tsx';
import { VoicePanel } from './VoicePanel.tsx';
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

type TabName = 'shot' | 'captions' | 'music' | 'sound' | 'export';

const toForm = ({ episodeId, version, saveId, ...settings }: FinalCut): FinalSettings => settings;

function toChanges(form: FinalSettings, saved: FinalCut) {
  const changed = Object.entries(form).filter(
    ([field, value]) =>
      JSON.stringify(value) !== JSON.stringify(saved[field as keyof FinalSettings]),
  );
  return { changes: Object.fromEntries(changed) };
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
  /** 照主人选的换过声音，还没有裁。能裁多少、还差什么都看它。 */
  const { voices, lyrics, music } = form;
  const voiced = useMemo(
    () => applyVoices(timeline, { voices, lyrics, music }).shots,
    [timeline, voices, lyrics, music],
  );
  /** 主人什么都没有选时放哪里的声音。 */
  const automatic = useMemo(
    () => applyVoices(timeline, { voices: [], lyrics, music }).shots,
    [timeline, lyrics, music],
  );
  const song = isSong(music) ? musics.find(({ id }) => id === music?.musicId) : undefined;

  const [tab, setTab] = useState<TabName>('shot');
  /** 打开过一次之后就一直留着，正在做的进度和没弄清的提交都还在。 */
  const [hasOpenedExport, setHasOpenedExport] = useState(false);
  const [hasOpenedSound, setHasOpenedSound] = useState(false);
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
        <p>
          还没有镜头。先在{timeline.label === 'MV' ? '“照歌切”里切' : '“剧本”或“分镜”里建'}
          好，再来这里。
        </p>
      </Page>
    );
  }
  const open = (next: TabName) => {
    setTab(next);
    if (next === 'export') setHasOpenedExport(true);
    if (next === 'sound') setHasOpenedSound(true);
  };
  const change = (changes: Partial<FinalSettings>) => edit({ ...form, ...changes });
  /** 设成这一集的歌、或者换了一首时，歌词对好的时间直接搬过来。没有换歌的，调过的那几句不动。 */
  const changeMusic = (next: FinalSettings['music']) => {
    const phrases = musics.find(({ id }) => id === next?.musicId)?.phrases;
    const isOther = next?.musicId !== music?.musicId;
    if (!next || !isSong(next) || (isSong(music) && !isOther)) return change({ music: next });
    const { saved } = editor;
    // 换回保存过的那一首，时间也是那时候的。
    if (isOther && isSong(saved.music) && saved.music?.musicId === next.musicId) {
      return change({ music: next, lyrics: saved.lyrics });
    }
    const lines = timeline.shots.flatMap((one) => one.lines);
    const found = phrases ? lyricsFrom(phrases, lines, next.fromMs) : [];
    change({
      music: next,
      lyrics: isOther ? carryLyrics(lyrics, found) : fillLyrics(lyrics, found, { keeps: true }),
    });
  };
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
              onChange={open}
              tabs={[
                {
                  value: 'shot',
                  label: `镜头 ${shot.number}`,
                  children: (
                    <>
                      <ShotCutPanel
                        shots={voiced}
                        index={shotIndex}
                        cuts={form.shots}
                        music={music}
                        frameRate={timeline.frameRate}
                        cutPage={timeline.followsSong ? cutPath(episodeId, shot.shotId) : null}
                        onChange={(shots) => change({ shots })}
                        player={player}
                      />
                      <VoicePanel
                        found={automatic}
                        shots={plan.timeline.shots}
                        index={shotIndex}
                        voices={form.voices}
                        onChange={(voices) => change({ voices })}
                        player={player}
                      />
                    </>
                  ),
                },
                {
                  value: 'captions',
                  label: '字幕和画面',
                  children: (
                    <>
                      <CaptionPanel form={form} onChange={change} />
                      <TitlesPanel
                        titles={form.titles}
                        name={timeline.label}
                        durationMs={plan.timeline.durationMs}
                        onChange={(titles) => change({ titles })}
                        player={player}
                      />
                    </>
                  ),
                },
                {
                  value: 'music',
                  label: '音乐',
                  children: (
                    <>
                      <MusicPanel
                        workId={workId}
                        isMv={timeline.followsSong === true}
                        musics={musics}
                        music={form.music}
                        durationMs={plan.timeline.durationMs}
                        onChange={changeMusic}
                        refresh={refresh}
                      />
                      {/* MV 的字幕照歌里对好的时间出，不一句一句标。 */}
                      {song && music && !timeline.followsSong && (
                        <LyricsPanel
                          shots={plan.timeline.shots}
                          workId={workId}
                          song={song}
                          music={music}
                          lyrics={lyrics}
                          onChange={(next) => change({ lyrics: next })}
                          player={player}
                        />
                      )}
                    </>
                  ),
                },
                {
                  value: 'sound',
                  label: '声音',
                  children: hasOpenedSound && (
                    <SoundPanel
                      workId={workId}
                      episodeId={episodeId}
                      form={form}
                      onChange={change}
                    />
                  ),
                },
                {
                  value: 'export',
                  label: '导出',
                  children: hasOpenedExport && (
                    <ExportPanel
                      workId={workId}
                      episodeId={episodeId}
                      frame={timeline}
                      shots={voiced}
                      settings={form}
                      plan={plan}
                      fingerprint={
                        latest.cut.version === editor.saved.version ? latest.fingerprint : null
                      }
                      isSaved={!editor.changed}
                    />
                  ),
                },
              ]}
            />
            <SaveSection editor={editor} describe={(cut) => describeFinal(cut, timeline, musics)} />
          </form>
        }
      >
        <header className="final-header">
          <h1>{timeline.label}</h1>
          <span className="muted">
            {timeline.shots.length} 个镜头，共 {clock(plan.timeline.durationMs)}
          </span>
        </header>
        <RefreshProblem problem={problem} refresh={refresh} />
        <Gaps
          shots={voiced}
          settings={form}
          plan={plan}
          onChange={(shots) => change({ shots })}
          onFill={() => open('sound')}
          onOpen={(shotId) => {
            setChosenId(shotId);
            open('shot');
          }}
        />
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
