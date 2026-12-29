import { type ComponentType, lazy } from 'react';

const RETRY_AFTER_MS = 1000;
const loaders: (() => Promise<unknown>)[] = [];

/** 用到哪一页才下载哪一页的脚本。没下载下来时再试一次，还不行就由 PageBoundary 说明。 */
function page<P extends object>(load: () => Promise<ComponentType<P>>) {
  loaders.push(load);
  return lazy(async () => ({
    default: await load().catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
      return load();
    }),
  }));
}

export const HomePage = page(async () => (await import('./pages/HomePage.tsx')).HomePage);
export const NewWorkPage = page(async () => (await import('./pages/NewWorkPage.tsx')).NewWorkPage);
export const EditWorkPage = page(
  async () => (await import('./pages/EditWorkPage.tsx')).EditWorkPage,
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
export const EpisodePage = page(async () => (await import('./pages/EpisodePage.tsx')).EpisodePage);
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
export const MembersPage = page(async () => (await import('./pages/MembersPage.tsx')).MembersPage);

/** 先显示眼前这一页，空下来再把其余的下载好，之后换页就不用等。没下载下来不要紧，用到时会再下载。 */
export function preloadPages() {
  for (const load of loaders) load().catch(() => {});
}
