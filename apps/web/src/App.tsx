import { type CurrentUser, ROLE_LABELS } from '@green-fruit/shared';
import { useCallback, useMemo, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes } from 'react-router';
import { ApiFailure, api } from './api.ts';
import { CharacterPage } from './pages/CharacterPage.tsx';
import { EditWorkPage } from './pages/EditWorkPage.tsx';
import { EpisodePage } from './pages/EpisodePage.tsx';
import { EpisodesPage } from './pages/EpisodesPage.tsx';
import { MembersPage } from './pages/MembersPage.tsx';
import { NewSettingPage } from './pages/NewSettingPage.tsx';
import { NewWorkPage } from './pages/NewWorkPage.tsx';
import { ReferencePage } from './pages/ReferencePage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { ShotPage } from './pages/ShotPage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';
import { WorkJobsPage } from './pages/WorkJobsPage.tsx';
import { WorksPage } from './pages/WorksPage.tsx';
import { SessionContext } from './session.tsx';
import { confirmLeave, useLeaveGuard } from './unsaved.ts';
import { useLoad } from './useLoad.ts';

/** 先确认是谁在用，再决定显示登录页还是 studio。登录后留在原来的地址。 */
export function App() {
  const { state, reload } = useLoad<CurrentUser>('/api/session');

  if (state.status === 'loading') return <p className="page muted">正在读取…</p>;
  if (state.status === 'ready') return <Studio user={state.data} onSignedOut={reload} />;
  if (state.failure.code === 'not_signed_in') return <SignInPage onSignedIn={reload} />;
  return (
    <div className="page">
      <div className="notice error" role="alert">
        <p>读取失败：{state.failure.message}</p>
        <button type="button" onClick={reload}>
          重试
        </button>
      </div>
    </div>
  );
}

function Studio({ user, onSignedOut }: { user: CurrentUser; onSignedOut: () => void }) {
  const [problem, setProblem] = useState('');
  useLeaveGuard();
  const expire = useCallback(() => onSignedOut(), [onSignedOut]);
  const session = useMemo(() => ({ user, expire }), [user, expire]);

  async function signOut() {
    if (!confirmLeave()) return;
    try {
      await api('DELETE', '/api/session');
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.code !== 'not_signed_in') return setProblem(`退出失败：${error.message}`);
    }
    onSignedOut();
  }

  return (
    <SessionContext value={session}>
      <header className="topbar">
        <Link to="/works" className="brand">
          漫剧创作
        </Link>
        <nav>
          <NavLink to="/works">作品</NavLink>
          {user.role === 'admin' && <NavLink to="/members">成员</NavLink>}
        </nav>
        <span className="who">
          {user.username}（{ROLE_LABELS[user.role]}）
        </span>
        <button type="button" onClick={signOut}>
          退出
        </button>
      </header>
      <main className="page">
        {problem && (
          <p className="notice error" role="alert">
            {problem}
          </p>
        )}
        <Routes>
          <Route path="/" element={<Navigate to="/works" replace />} />
          <Route path="/works" element={<WorksPage />} />
          <Route path="/works/new" element={<NewWorkPage />} />
          <Route path="/works/:id" element={<EditWorkPage />} />
          <Route path="/works/:id/settings" element={<SettingsPage />} />
          <Route path="/works/:id/episodes" element={<EpisodesPage />} />
          <Route path="/works/:id/jobs" element={<WorkJobsPage />} />
          <Route path="/episodes/:id" element={<EpisodePage />} />
          <Route path="/shots/:id" element={<ShotPage />} />
          <Route path="/works/:id/characters/new" element={<NewSettingPage kind="character" />} />
          <Route path="/works/:id/locations/new" element={<NewSettingPage kind="location" />} />
          <Route path="/characters/:id" element={<CharacterPage />} />
          <Route path="/characters/:id/looks/new" element={<NewSettingPage kind="look" />} />
          <Route path="/looks/:id" element={<ReferencePage kind="look" key="look" />} />
          <Route path="/locations/:id" element={<ReferencePage kind="location" key="location" />} />
          {user.role === 'admin' && <Route path="/members" element={<MembersPage />} />}
          <Route path="*" element={<p>没有这个页面。</p>} />
        </Routes>
      </main>
    </SessionContext>
  );
}
