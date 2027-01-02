import type { ShotProgress } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { STEPS, type StepContext } from '../src/shell/steps.ts';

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
