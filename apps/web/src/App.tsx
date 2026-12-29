import type { CurrentUser } from '@green-fruit/shared';
import { useCallback, useMemo, useRef } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { ApiFailure, api } from './api.ts';
import { LoadFailure } from './LoadedView.tsx';
import { CharacterPage } from './pages/CharacterPage.tsx';
import { EditWorkPage } from './pages/EditWorkPage.tsx';
import { EpisodePage } from './pages/EpisodePage.tsx';
import { EpisodesPage } from './pages/EpisodesPage.tsx';
import { MembersPage } from './pages/MembersPage.tsx';
import { ModelsPage } from './pages/ModelsPage.tsx';
import { NewSettingPage } from './pages/NewSettingPage.tsx';
import { NewWorkPage } from './pages/NewWorkPage.tsx';
import { ReferencePage } from './pages/ReferencePage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { ShotPage } from './pages/ShotPage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';
import { WorkJobsPage } from './pages/WorkJobsPage.tsx';
import { WorksPage } from './pages/WorksPage.tsx';
import { SettingsSide } from './SettingsSide.tsx';
import { ShotsSide } from './ShotsSide.tsx';
import { ScriptPage } from './script/ScriptPage.tsx';
import { SessionContext } from './session.tsx';
import { Page, WorkspaceLayout } from './shell/Page.tsx';
import { PageBoundary } from './shell/PageBoundary.tsx';
import { PlaceProvider, usePlace } from './shell/place.tsx';
import { Rail } from './shell/Rail.tsx';
import { TopBar } from './shell/TopBar.tsx';
import { useScrollKeys } from './shell/useScrollKeys.ts';
import { notify } from './ui/Toast.tsx';
import { UiProvider } from './ui/UiProvider.tsx';
import { LeaveGuard, useConfirmLeave } from './unsaved.tsx';
import { useLoad } from './useLoad.ts';
import './shell/shell.css';
import './pages.css';
import './script/script.css';

export function App() {
  return (
    <UiProvider>
      <Entrance />
    </UiProvider>
  );
}

/** 先确认是谁在用，再决定显示登录页还是 studio。登录后留在原来的地址。 */
function Entrance() {
  const { state, reload } = useLoad<CurrentUser>('/api/session');

  if (state.status === 'loading') return <p className="loading">正在读取…</p>;
  if (state.status === 'ready') return <Studio user={state.data} onSignedOut={reload} />;
  if (state.failure.code === 'not_signed_in') return <SignInPage onSignedIn={reload} />;
  return (
    <main className="page">
      <LoadFailure failure={state.failure} reload={reload} />
    </main>
  );
}

function Studio({ user, onSignedOut }: { user: CurrentUser; onSignedOut: () => void }) {
  const confirmLeave = useConfirmLeave();
  const expire = useCallback(() => onSignedOut(), [onSignedOut]);
  const session = useMemo(() => ({ user, expire }), [user, expire]);

  async function signOut() {
    if (!(await confirmLeave())) return;
    try {
      await api('DELETE', '/api/session');
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.code !== 'not_signed_in') return notify(`退出失败：${error.message}`, 'bad');
    }
    onSignedOut();
  }

  return (
    <SessionContext value={session}>
      <PlaceProvider>
        <LeaveGuard />
        <Frame user={user} onSignOut={() => void signOut()} />
      </PlaceProvider>
    </SessionContext>
  );
}

/** 外壳：左边窄栏，作品里面还有顶栏，其余是页面自己的内容。 */
function Frame({ user, onSignOut }: { user: CurrentUser; onSignOut: () => void }) {
  const { isInWork } = usePlace();
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  useScrollKeys(main);
  return (
    <div className="shell">
      <button type="button" className="skip button" onClick={() => main.current?.focus()}>
        跳到页面内容
      </button>
      <Rail user={user} onSignOut={onSignOut} />
      <div className="shell-main">
        {isInWork && <TopBar />}
        <main ref={main} tabIndex={-1} className="content">
          <PageBoundary resetKey={pathname}>
            <Routes>
              <Route path="/" element={<Navigate to="/works" replace />} />
              <Route path="/works" element={<WorksPage />} />
              <Route path="/works/new" element={<NewWorkPage />} />
              <Route path="/works/:id" element={<EditWorkPage />} />
              <Route path="/works/:id/script" element={<ScriptPage />} />
              <Route path="/works/:id/settings" element={<SettingsPage />} />
              <Route path="/works/:id/episodes" element={<EpisodesPage />} />
              <Route path="/works/:id/jobs" element={<WorkJobsPage />} />
              <Route path="/episodes/:id" element={<EpisodePage />} />
              <Route element={<WorkspaceLayout side={<ShotsSide />} />}>
                <Route path="/shots/:id" element={<ShotPage />} />
              </Route>
              <Route
                path="/works/:id/characters/new"
                element={<NewSettingPage kind="character" />}
              />
              <Route path="/works/:id/locations/new" element={<NewSettingPage kind="location" />} />
              <Route path="/characters/:id/looks/new" element={<NewSettingPage kind="look" />} />
              <Route element={<WorkspaceLayout side={<SettingsSide />} />}>
                <Route path="/characters/:id" element={<CharacterPage />} />
                <Route path="/looks/:id" element={<ReferencePage kind="look" key="look" />} />
                <Route
                  path="/locations/:id"
                  element={<ReferencePage kind="location" key="location" />}
                />
              </Route>
              {user.role === 'admin' && <Route path="/members" element={<MembersPage />} />}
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
        </main>
      </div>
    </div>
  );
}
