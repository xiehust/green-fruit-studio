import type { MusicStudio } from '@green-fruit/shared';
import { useMemo } from 'react';
import { useParams } from 'react-router';
import { LoadedView } from '../LoadedView.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { useActivity } from '../useActivity.ts';
import { changesInWork, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { WorkTabs } from '../WorkTabs.tsx';
import { Library } from './Library.tsx';
import { MakeMusic } from './MakeMusic.tsx';
import { MvSong, useMvSong } from './MvSong.tsx';
import { Pieces } from './Pieces.tsx';
import './music.css';

/** 一部作品的音乐，见 ADR 0040：出歌、出配乐，听候选，选一首；上传的也在这里。 */
export function MusicPage() {
  const { id = '' } = useParams();
  const url = `/api/works/${encodeURIComponent(id)}/music`;
  const { state, reload } = useLoad<MusicStudio>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Studio key={loaded.workId} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

function Studio({ loaded, url }: { loaded: MusicStudio; url: string }) {
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  const { workId, workName, models, pieces, musics } = latest;
  const jobs = useMemo(
    () => [...pieces.map(({ job }) => job), ...musics.flatMap(({ partsJob }) => partsJob ?? [])],
    [pieces, musics],
  );
  usePolling(useActivity(jobs), refresh);
  useKeepFresh(read, changesInWork(workId, 'works', 'jobs', 'final', 'models'), { loaded });
  const useSong = useMvSong(latest, refresh);
  const isMv = latest.mv !== null;
  const singer = models.find(({ makes }) => makes === 'song');
  return (
    <Page title={isMv ? '歌' : workName}>
      <WorkTabs workId={workId} />
      <RefreshProblem problem={problem} refresh={refresh} />
      <MvSong studio={latest} onUse={useSong} onChanged={refresh} />
      <div className="music-page">
        <MakeMusic {...{ url, models, pieces, read }} onlySong={isMv} />
        <div className="music-results">
          <Pieces {...{ url, pieces }} onUse={isMv ? useSong : null} onChanged={refresh} />
          <Library
            {...{ workId, musics }}
            onUse={isMv ? useSong : null}
            cannotListen={singer?.problem ?? null}
            onChanged={refresh}
          />
        </div>
      </div>
    </Page>
  );
}
