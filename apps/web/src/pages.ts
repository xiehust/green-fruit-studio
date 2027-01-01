import { type ComponentType, createElement, lazy, Suspense } from 'react';

const RETRY_AFTER_MS = 1000;
const loaders: (() => Promise<unknown>)[] = [];

/** 这一页的脚本没下载下来。React 会记住失败，所以只有刷新网页才会重新下载。 */
export class PageNotDownloadedError extends Error {}

/**
 * 用到哪一页才下载哪一页的脚本。没下载下来时再试一次，还不行就由 PageBoundary 说明。每一页有自己的
 * Suspense：换页时 React 会留着已经显示的内容，共用一个的话，网络慢时点了就一直没有反应。
 */
function page<P extends object>(load: () => Promise<ComponentType<P>>) {
  loaders.push(load);
  const Loaded = lazy(async () => {
    try {
      return { default: await load() };
    } catch {
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
    }
    try {
      return { default: await load() };
    } catch (cause) {
      throw new PageNotDownloadedError('这一页的脚本没下载下来', { cause });
    }
  });
  const fallback = createElement('p', { className: 'loading' }, '正在读取…');
  // biome-ignore lint/correctness/noComponentHookFactories: 每一页在下面只建一次，不会反复重建
  return function DownloadedPage(props: P) {
    return createElement(Suspense, { fallback }, createElement(Loaded, props));
  };
}

export const HomePage = page(async () => (await import('./pages/HomePage.tsx')).HomePage);
export const ArchivedPage = page(
  async () => (await import('./pages/ArchivedPage.tsx')).ArchivedPage,
);
export const NewWorkPage = page(async () => (await import('./pages/NewWorkPage.tsx')).NewWorkPage);
export const EditWorkPage = page(
  async () => (await import('./pages/EditWorkPage.tsx')).EditWorkPage,
);
export const ScriptPage = page(async () => (await import('./script/ScriptPage.tsx')).ScriptPage);
export const RescriptPage = page(
  async () => (await import('./rescript/RescriptPage.tsx')).RescriptPage,
);
export const SettingsPage = page(
  async () => (await import('./pages/SettingsPage.tsx')).SettingsPage,
);
export const EpisodesPage = page(
  async () => (await import('./pages/EpisodesPage.tsx')).EpisodesPage,
);
export const WorkJobsPage = page(
  async () => (await import('./pages/WorkJobsPage.tsx')).WorkJobsPage,
);
export const CanvasPage = page(async () => (await import('./canvas/CanvasPage.tsx')).CanvasPage);
export const EpisodeShotsPage = page(
  async () => (await import('./pages/EpisodeShotsPage.tsx')).EpisodeShotsPage,
);
export const EpisodeStagePage = page(
  async () => (await import('./stage/EpisodeStagePage.tsx')).EpisodeStagePage,
);
export const StagePage = page(async () => (await import('./stage/StagePage.tsx')).StagePage);
export const FinalPage = page(async () => (await import('./final/FinalPage.tsx')).FinalPage);
export const ShotPage = page(async () => (await import('./pages/ShotPage.tsx')).ShotPage);
export const NewSettingPage = page(
  async () => (await import('./pages/NewSettingPage.tsx')).NewSettingPage,
);
export const CharacterPage = page(
  async () => (await import('./pages/CharacterPage.tsx')).CharacterPage,
);
export const ReferencePage = page(
  async () => (await import('./pages/ReferencePage.tsx')).ReferencePage,
);
export const ModelsPage = page(async () => (await import('./pages/ModelsPage.tsx')).ModelsPage);
export const MembersPage = page(async () => (await import('./pages/MembersPage.tsx')).MembersPage);
export const AboutPage = page(async () => (await import('./pages/AboutPage.tsx')).AboutPage);

export const ApprovalsPage = page(
  async () => (await import('./approvals/ApprovalsPage.tsx')).ApprovalsPage,
);
export const ApprovalPage = page(
  async () => (await import('./approvals/ApprovalPage.tsx')).ApprovalPage,
);

/** 先显示眼前这一页，空下来再把其余的下载好，之后换页就不用等。没下载下来不要紧，用到时会再下载。 */
export function preloadPages() {
  for (const load of loaders) load().catch(() => {});
}
