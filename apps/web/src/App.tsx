import type { SignedIn } from '@green-fruit/shared';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { AgentInvite } from './agent/AgentInvite.tsx';
import { AgentPanel } from './agent/AgentPanel.tsx';
import { AgentProvider } from './agent/AgentProvider.tsx';
import { ApiFailure, api } from './api.ts';
import { ArchivedBar } from './archive/ArchivedBar.tsx';
import { LoadFailure } from './LoadedView.tsx';
import { live } from './live.ts';
import { OldEpisodeStagePage, OldStagePage } from './pages/OldStagePage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';
import {
  AboutPage,
  ApprovalPage,
  ApprovalsPage,
  ArchivedPage,
  CanvasPage,
  CharacterPage,
  CutPage,
  EditWorkPage,
  EpisodeShotsPage,
  EpisodesPage,
  FinalPage,
  HomePage,
  MembersPage,
  ModelsPage,
  MusicPage,
  NewSettingPage,
  NewWorkPage,
  preloadPages,
  ReferencePage,
  RescriptPage,
  ScriptPage,
  SettingsPage,
  ShotPage,
  WorkJobsPage,
} from './pages.ts';
import { FullPreviewProvider } from './preview/FullPreview.tsx';
import { ShotPreview } from './preview/ShotPreview.tsx';
import { SettingsSide } from './SettingsSide.tsx';
import { SessionContext, useSession } from './session.tsx';
import { Page, WorkspaceLayout } from './shell/Page.tsx';
import { PageBoundary } from './shell/PageBoundary.tsx';
import { PlaceProvider, usePlace } from './shell/place.tsx';
import { Rail } from './shell/Rail.tsx';
import { TopBar } from './shell/TopBar.tsx';
import { useScrollKeys } from './shell/useScrollKeys.ts';
import { EpisodeShotsProvider } from './shot/EpisodeShots.tsx';
import { ShotList } from './shot/ShotList.tsx';
import { classes } from './ui/classes.ts';
import { LockedContext } from './ui/locked.ts';
import { notify } from './ui/Toast.tsx';
import { UiProvider } from './ui/UiProvider.tsx';
import { LeaveGuard, useConfirmLeave } from './unsaved.tsx';
import { useLoad } from './useLoad.ts';
import { useReportViewing } from './viewing.ts';
import './shell/shell.css';
import './pages.css';
import './batch/batch.css';
import './segment/segment.css';
import './script/script.css';
import './shot/shot.css';
import './images/images.css';

export function App() {
  return (
    <UiProvider>
      <Entrance />
    </UiProvider>
  );
}

/** 先确认是谁在用，再决定显示登录页还是 studio。登录后留在原来的地址。不用登录时没有登录页。 */
function Entrance() {
  const { state, reload } = useLoad<SignedIn>('/api/session');

  if (state.status === 'loading') return <p className="loading">正在读取…</p>;
  if (state.status === 'ready') return <Studio signedIn={state.data} onSignedOut={reload} />;
  if (state.failure.code === 'not_signed_in') return <SignInPage onSignedIn={reload} />;
  return (
    <main className="page">
      <LoadFailure failure={state.failure} reload={reload} />
    </main>
  );
}

function Studio({ signedIn, onSignedOut }: { signedIn: SignedIn; onSignedOut: () => void }) {
  const confirmLeave = useConfirmLeave();
  const expire = useCallback(() => onSignedOut(), [onSignedOut]);
  const session = useMemo(
    () => ({ user: signedIn, needsSignIn: signedIn.needsSignIn, expire }),
    [signedIn, expire],
  );

  // 要在页面开始读内容之前：读的时候变了的，才不会漏掉。
  useLayoutEffect(() => live.start(), []);

  async function signOut() {
    if (!(await confirmLeave())) return;
    try {
      await api('DELETE', '/api/session');
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      // 刚在命令行里改成了不用登录的，没有“退出”这一项了，重新读一次就好。
      const isGone = error.code === 'not_signed_in' || error.code === 'not_found';
      if (!isGone) return notify(`退出失败：${error.message}`, 'bad');
    }
    onSignedOut();
  }

  return (
    <SessionContext value={session}>
      <PlaceProvider>
        <LeaveGuard />
        <FullPreviewProvider>
          <AgentProvider>
            <Frame onSignOut={() => void signOut()} />
          </AgentProvider>
        </FullPreviewProvider>
      </PlaceProvider>
    </SessionContext>
  );
}

/** 手机上也要看得清楚、点得准的页面。别的页面要大一点的屏幕，窄了就左右滚动。 */
const FITS_PHONE = /^\/approvals(\/|$)/;

/** 等眼前这一页读完再下载别的页，不和它抢。 */
const PRELOAD_AFTER_MS = 2000;

/** 外壳：左边窄栏，作品里面还有顶栏，其余是页面自己的内容。 */
function Frame({ onSignOut }: { onSignOut: () => void }) {
  const { user, needsSignIn } = useSession();
  const { isInWork, workId, summary } = usePlace();
  const archived = summary?.archived ?? null;
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  useScrollKeys(main);
  useReportViewing();
  useEffect(() => {
    const timer = setTimeout(preloadPages, PRELOAD_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className={classes('shell', FITS_PHONE.test(pathname) && 'fits-phone')}>
      <button type="button" className="skip button" onClick={() => main.current?.focus()}>
        跳到页面内容
      </button>
      <Rail onSignOut={onSignOut} />
      <div className="shell-main">
        {isInWork && <TopBar />}
        {workId && archived && <ArchivedBar workId={workId} archived={archived} />}
        <main ref={main} tabIndex={-1} className="content">
          {/* 归档的作品只能看，里面的按钮和输入框都不能用，见 ui/locked.ts。 */}
          <LockedContext value={archived !== null}>
            <PageBoundary resetKey={pathname}>
              <Routes>
                <Route path="/" element={<Navigate to="/works" replace />} />
                <Route path="/works" element={<HomePage />} />
                <Route path="/works/new" element={<NewWorkPage />} />
                <Route path="/works/archived" element={<ArchivedPage />} />
                <Route path="/works/:id" element={<EditWorkPage />} />
                <Route path="/works/:id/script" element={<ScriptPage />} />
                <Route path="/works/:id/script/compare" element={<RescriptPage />} />
                <Route path="/works/:id/settings" element={<SettingsPage />} />
                <Route path="/works/:id/episodes" element={<EpisodesPage />} />
                <Route path="/works/:id/music" element={<MusicPage />} />
                <Route path="/works/:id/jobs" element={<WorkJobsPage />} />
                <Route path="/episodes/:id" element={<CanvasPage />} />
                <Route path="/episodes/:id/cut" element={<CutPage />} />
                <Route path="/episodes/:id/final" element={<FinalPage />} />
                <Route
                  element={
                    <EpisodeShotsProvider>
                      <WorkspaceLayout side={<ShotList />} footer={<ShotPreview />} />
                    </EpisodeShotsProvider>
                  }
                >
                  <Route path="/episodes/:id/shots" element={<EpisodeShotsPage />} />
                  <Route path="/episodes/:id/stage" element={<OldEpisodeStagePage />} />
                  <Route path="/shots/:id" element={<ShotPage />} />
                  <Route path="/scenes/:id/stage" element={<OldStagePage />} />
                </Route>
                <Route
                  path="/works/:id/characters/new"
                  element={<NewSettingPage kind="character" />}
                />
                <Route
                  path="/works/:id/locations/new"
                  element={<NewSettingPage kind="location" />}
                />
                <Route path="/characters/:id/looks/new" element={<NewSettingPage kind="look" />} />
                <Route element={<WorkspaceLayout side={<SettingsSide />} />}>
                  <Route path="/characters/:id" element={<CharacterPage />} />
                  <Route path="/looks/:id" element={<ReferencePage kind="look" key="look" />} />
                  <Route
                    path="/locations/:id"
                    element={<ReferencePage kind="location" key="location" />}
                  />
                </Route>
                <Route path="/about" element={<AboutPage />} />
                <Route path="/approvals" element={<ApprovalsPage />} />
                <Route path="/approvals/:id" element={<ApprovalPage />} />
                {needsSignIn && user.role === 'admin' && (
                  <Route path="/members" element={<MembersPage />} />
                )}
                {user.role === 'admin' && <Route path="/models/*" element={<ModelsPage />} />}
                <Route
                  path="*"
                  element={
                    <Page title="没有这个页面">
                      <p>地址可能写错了，或者内容已经删除。</p>
                    </Page>
                  }
                />
              </Routes>
            </PageBoundary>
          </LockedContext>
        </main>
      </div>
      <AgentPanel />
      <AgentInvite />
    </div>
  );
}
