import type { ShotProgress, WorkSummary } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { type StepContext, stepsOf } from '../src/shell/steps.ts';

const STEPS = stepsOf(null);
const MV = {
  work: { kind: 'mv' },
  song: { name: '海风', isTimed: true },
  references: { approved: 0, total: 0 },
  voices: { missing: 0, shots: 0 },
} as WorkSummary;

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

test('顶栏的几步，和各管哪些页面', () => {
  expect(STEPS.map(({ label }) => label)).toEqual(['画布', '剧本', '设定', '分镜', '成片']);
  const ownerOf = (path: string) => STEPS.filter(({ owns }) => owns.test(path)).map((s) => s.label);
  expect(ownerOf('/shots/a1')).toEqual(['分镜']);
  expect(ownerOf('/episodes/e')).toEqual(['画布']);
});

test('MV 的几步：歌没有选、没有对过歌词时不能切，没有切好镜头时不能拍；各管各的页面', () => {
  const steps = stepsOf(MV);
  expect(steps.map(({ label }) => label)).toEqual(['画布', '歌', '照歌切', '设定', '拍', '成片']);
  const at = (label: string, context: Partial<StepContext>) => {
    const step = steps.find((one) => one.label === label);
    const given = { workId: 'w', episodeId: 'e', shotId: null, script: null, ...context };
    const whole = { summary: MV, progress: null, ...given } as StepContext;
    return { locked: step?.locked?.(whole) ?? null, mark: step?.mark(whole), to: step?.to(whole) };
  };
  const without = { ...MV, song: null } as WorkSummary;
  const untimed = { ...MV, song: { name: '海风', isTimed: false } } as WorkSummary;
  expect(at('歌', {}).mark).toEqual({ kind: 'done', text: '用“海风”' });
  expect(at('歌', { summary: without }).mark).toEqual({ kind: 'todo', text: '还没有选' });
  expect(at('照歌切', { summary: without }).locked).toBe('先在“歌”里选一首');
  expect(at('照歌切', { summary: untimed }).locked).toContain('对好歌词');
  expect(at('照歌切', { shotId: 's' })).toMatchObject({
    locked: null,
    to: '/episodes/e/cut?shot=s',
  });
  const progress = { shots: [] } as unknown as StepContext['progress'];
  expect([at('拍', { progress }).locked, at('成片', { progress }).locked]).toEqual([
    '先在“照歌切”里切好镜头',
    '先在“照歌切”里切好镜头',
  ]);
  expect(at('设定', { progress }).locked).toBeNull();
  const ownerOf = (path: string) => steps.filter(({ owns }) => owns.test(path)).map((s) => s.label);
  expect(ownerOf('/episodes/e/cut')).toEqual(['照歌切']);
  expect(ownerOf('/works/w/music')).toEqual(['歌']);
});
