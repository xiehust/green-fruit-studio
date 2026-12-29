import type { EpisodeTimeline, SegmentPreview, ShotJobs } from '@green-fruit/shared';
import { expect, type Page } from '@playwright/test';
import { openReadyShot } from './support.ts';

export interface PlannedShot {
  seconds: number;
  /** 从这个镜头起是新的一场。 */
  startsScene?: boolean;
  text?: string;
  /** none 没有视频，latest 有候选、没有选用，selected 选用了。 */
  video: 'none' | 'latest' | 'selected';
}

/**
 * 用接口和模拟模型做好一集：配音、视频都由真的后台进程做出来，不是假的文件。停在第一个镜头的页面。
 */
export async function buildEpisode(page: Page, name: string, plan: readonly PlannedShot[]) {
  const [first, ...rest] = plan;
  if (!first) throw new Error('至少要有一个镜头');
  const story = await openReadyShot(page, {
    name,
    durationMs: first.seconds * 1000,
    text: first.text ?? '',
    budgetYuan: '10000',
  });
  const { create, change, send, episodeId } = story;
  const read = async <T>(url: string): Promise<T> => (await page.request.get(url)).json();
  const shotIds = [story.shotId];
  let sceneId = story.sceneId;
  for (const [index, { seconds, startsScene, text }] of rest.entries()) {
    if (startsScene) {
      const scene = await create(`/api/episodes/${episodeId}/scenes`, {
        locationId: story.locationId,
        time: `第 ${index + 2} 夜`,
      });
      sceneId = scene.id;
    }
    const shot = await create(`/api/scenes/${sceneId}/shots`, {});
    const line = {
      id: crypto.randomUUID(),
      characterId: story.characterId,
      text,
      tone: '',
      offscreen: false,
    };
    await change(`/api/shots/${shot.id}`, 1, {
      action: `第 ${index + 2} 个动作`,
      size: 'medium',
      lines: text ? [line] : [],
      cast: [{ characterId: story.characterId, lookId: story.lookId }],
      durationMs: seconds * 1000,
    });
    shotIds.push(shot.id);
  }

  const jobsOf = (shotId: string) => read<ShotJobs>(`/api/shots/${shotId}/jobs`);
  const waitFor = (what: string, test: () => Promise<boolean>) =>
    expect.poll(test, { message: what, timeout: 240_000, intervals: [500] }).toBe(true);
  for (const [index, { text }] of plan.entries()) {
    if (!text) continue;
    const { lines } = await jobsOf(shotIds[index] as string);
    await send('post', `/api/shots/${shotIds[index]}/speech`, {
      requestId: crypto.randomUUID(),
      lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
    });
  }
  const timeline = () => read<EpisodeTimeline>(`/api/episodes/${episodeId}/timeline`);
  await waitFor('配音都做好了', async () =>
    (await timeline()).shots.every(({ lines }) => lines.every(({ speech }) => speech !== null)),
  );
  const filmed = plan.flatMap(({ video }, index) =>
    video === 'none' ? [] : [{ video, shotId: shotIds[index] as string }],
  );
  const segments = new Map<string, string>();
  const submitVideo = async (shotId: string) => {
    const { segment } = await read<{ segment: { id: string } }>(`/api/shots/${shotId}`);
    segments.set(shotId, segment.id);
    const { quote } = await read<SegmentPreview>(`/api/segments/${segment.id}/preview`);
    await send('post', `/api/segments/${segment.id}/videos`, {
      requestId: crypto.randomUUID(),
      fingerprint: quote?.fingerprint,
    });
  };
  for (const { shotId } of filmed) await submitVideo(shotId);
  await waitFor('视频都做好了', async () =>
    (await timeline()).shots
      .filter(({ shotId }) => segments.has(shotId))
      .every(({ picture }) => picture.kind === 'video'),
  );
  for (const { video, shotId } of filmed) {
    if (video !== 'selected') continue;
    const [candidate] = (await jobsOf(shotId)).candidates;
    const response = await page.request.post(`/api/segments/${segments.get(shotId)}/selection`, {
      headers: { origin: new URL(page.url()).origin },
      data: { jobId: candidate?.jobId, replaces: null },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  // 页面是在其余的镜头建好之前打开的。
  await page.reload();
  return { ...story, shotIds, submitVideo, timeline: await timeline() };
}
