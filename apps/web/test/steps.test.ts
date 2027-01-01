import type { EpisodeProgress, SceneProgress, ShotProgress } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { STEPS, type StepContext } from '../src/shell/steps.ts';
import { stageTarget } from '../src/stage/scenes.ts';

test('分镜旁边的个数写明怎么数的：选用过又在重做的也算', () => {
  const shot = (changes: Partial<ShotProgress>) =>
    ({
      stage: 'selected',
      active: null,
      attentionJobId: null,
      failure: null,
      ...changes,
    }) as ShotProgress;
  const mark = (shots: ShotProgress[]) =>
    STEPS.find(({ label }) => label === '分镜')?.mark({
      progress: { shots },
    } as unknown as StepContext);
  expect(mark([shot({}), shot({ stage: 'to_select' })])).toEqual({
    ...{ kind: 'count', text: '1 / 2' },
    note: '2 个镜头里有 1 个选用过',
  });
  expect(mark([shot({}), shot({ active: 'busy' }), shot({ attentionJobId: 'j' })])).toEqual({
    ...{ kind: 'count', text: '3 / 3' },
    note: '3 个镜头里有 3 个选用过，其中 2 个又在重做，或者等你处理',
  });
});

const scene = (sceneId: string, changes: Partial<SceneProgress> = {}): SceneProgress => ({
  ...{ sceneId, number: 1, place: '旧站台', time: '', shotIds: [`${sceneId}1`, `${sceneId}2`] },
  ...{ hasPeople: true, arranged: false, openings: 0, ...changes },
});

test('舞台旁边写摆过几场，都摆过才打勾；没有人的场不算，没有摆过也不说还要处理', () => {
  const step = STEPS.find(({ label }) => label === '舞台');
  const mark = (scenes: SceneProgress[]) =>
    step?.mark({ progress: { scenes } } as unknown as StepContext);
  const empty = scene('c', { hasPeople: false });
  expect(mark([scene('a', { arranged: true }), scene('b'), empty])).toMatchObject({
    ...{ kind: 'count', text: '1 / 2' },
    note: expect.stringContaining('可以不摆'),
  });
  expect(mark([scene('a'), scene('b')])).toMatchObject({ kind: 'count', text: '0 / 2' });
  expect(mark([scene('a', { arranged: true }), empty])).toMatchObject({ kind: 'done' });
  expect(mark([empty])).toBeNull();
  // 顶栏的先后，和哪些页面算舞台。
  expect(STEPS.map(({ label }) => label)).toEqual([
    ...['画布', '剧本', '设定', '舞台', '分镜', '成片'],
  ]);
  const ownerOf = (path: string) => STEPS.filter(({ owns }) => owns.test(path)).map((s) => s.label);
  expect(ownerOf('/scenes/a/stage')).toEqual(['舞台']);
  expect(ownerOf('/episodes/e/stage')).toEqual(['舞台']);
  expect(ownerOf('/shots/a1')).toEqual(['分镜']);
});

test('点舞台去哪里：正在看的镜头那一场，上次看的那一场，再不然第一场；删掉的不算', () => {
  const progress = {
    scenes: [scene('空', { shotIds: [] }), scene('a'), scene('b')],
  } as unknown as EpisodeProgress;
  const go = (shotId: string | null, last: { sceneId: string; shotId: string | null } | null) =>
    stageTarget({ episodeId: 'e', shotId, progress, last });
  expect(go('b2', { sceneId: 'a', shotId: null })).toBe('/scenes/b/stage?shot=b2');
  expect(go(null, { sceneId: 'b', shotId: 'b1' })).toBe('/scenes/b/stage?shot=b1');
  expect(go(null, { sceneId: 'b', shotId: '删了' })).toBe('/scenes/b/stage');
  expect(go(null, { sceneId: '删了', shotId: null })).toBe('/scenes/a/stage');
  expect(go(null, null)).toBe('/scenes/a/stage');
  const unread = { episodeId: 'e', shotId: 'b2', progress: null, last: null };
  expect(stageTarget(unread)).toBe('/episodes/e/stage?shot=b2');

  // 成片页正选着的镜头，只有舞台跟着它去；分镜照旧打开要处理的。
  const context = {
    ...{ workId: 'w', episodeId: 'e', shotId: null, finalShotId: 'b2', progress },
    lastStage: { sceneId: 'a', shotId: null },
  } as unknown as StepContext;
  const to = (label: string) => STEPS.find((step) => step.label === label)?.to(context);
  expect(to('舞台')).toBe('/scenes/b/stage?shot=b2');
  expect(to('分镜')).not.toContain('b2');
});
