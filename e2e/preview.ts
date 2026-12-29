import { expect, type Page } from '@playwright/test';
import type { PlannedShot } from './episode.ts';

/** 页面里的窄条，和占满窗口的整集预演。 */
export const strip = (page: Page) => page.getByRole('region', { name: '整集预演' });
export const play = (page: Page) => strip(page).getByRole('button', { name: '播放', exact: true });
export const pause = (page: Page) => strip(page).getByRole('button', { name: '暂停', exact: true });
export const track = (page: Page) => strip(page).getByRole('slider', { name: '时间条' });
export const heading = (page: Page, number: number) =>
  expect(page.getByRole('heading', { level: 1 })).toHaveText(`镜头 ${number}`);
export const at = (page: Page, number: number, timeout = 5000) =>
  expect(track(page)).toHaveAttribute('aria-valuetext', new RegExp(`^镜头 ${number}( |，)`), {
    timeout,
  });

export const stills = (...seconds: number[]): PlannedShot[] =>
  seconds.map((one, index) => ({ seconds: one, video: 'none', startsScene: index === 2 }));

export const list = (page: Page) => page.getByRole('navigation', { name: '这一集的镜头' });

export const full = (page: Page) => page.getByRole('dialog', { name: '整集预演' });
export const fullTrack = (page: Page) => full(page).getByRole('slider', { name: '时间条' });
export const topButton = (page: Page) =>
  page.getByRole('banner').getByRole('button', { name: '整集预演' });
