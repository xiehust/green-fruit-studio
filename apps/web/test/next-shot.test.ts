import type { ShotProgress, ShotStage } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { attentionPath } from '../src/links.ts';
import {
  firstShot,
  isTodo,
  type ListedShot,
  nextShot,
  shotPath,
} from '../src/shot/EpisodeShots.tsx';

const shot = (id: string, stage: ShotStage, more: Partial<ShotProgress> = {}): ListedShot =>
  ({
    id,
    segmentId: `segment-${id}`,
    progress: {
      shotId: id,
      stage,
      reasons: [],
      candidates: 0,
      videoId: null,
      active: null,
      attentionJobId: null,
      failure: null,
      ...more,
    },
  }) as unknown as ListedShot;

test('从后面找起，到头再从前面找；要处理的先于没做完的', () => {
  const shots = [
    shot('1', 'to_select'),
    shot('2', 'selected'),
    shot('3', 'not_generated'),
    shot('4', 'expired'),
  ];
  expect(nextShot(shots, '2')?.id).toBe('4');
  expect(nextShot(shots, '4')?.id).toBe('1');
  expect(firstShot(shots)?.id).toBe('1');
  const done = [shot('1', 'selected'), shot('2', 'selected'), shot('3', 'no_speech')];
  expect(nextShot(done, '1')?.id).toBe('3');
  expect(nextShot([shot('1', 'selected')], '1')).toBeNull();
  expect(firstShot([shot('1', 'selected')])?.id).toBe('1');
});

test('合成一段的一起选，不把同一段的另一个当成下一个；正在生成的不用催', () => {
  const same = { ...shot('2', 'to_select'), segmentId: 'segment-1' };
  expect(nextShot([shot('1', 'to_select'), same], '1')).toBeNull();
  expect(
    nextShot([shot('1', 'selected'), shot('2', 'not_generated', { active: 'busy' })], '1'),
  ).toBe(null);
});

test('停着的任务和没生成成功的也算要处理，直接到那一条', () => {
  const failure = { jobId: 'job', kind: 'video' as const, problem: '', stopped: false };
  const failed = shot('1', 'not_generated', { failure });
  expect(isTodo(failed)).toBe(true);
  expect(shotPath(failed)).toBe('/shots/1#job-job');
  expect(shotPath(shot('1', 'to_select', { attentionJobId: 'other' }))).toBe('/shots/1#job-other');
  expect(shotPath(shot('1', 'expired'))).toBe('/shots/1#next');
  expect(shotPath(shot('1', 'to_select'))).toBe('/shots/1');
});

test('等人处理的任务直接到能处理的地方：停下的一起处理，其余的到自己那一条', () => {
  const none = { shotId: '1', attentionJobId: null, attentionHeld: false };
  const unknown = { ...none, attentionJobId: 'j' };
  expect(attentionPath('w', none)).toBeNull();
  expect(attentionPath('w', unknown)).toBe('/shots/1#job-j');
  expect(attentionPath('w', unknown, 'e')).toBe('/episodes/e?shot=1#job-j');
  expect(attentionPath('w', { ...unknown, attentionHeld: true }, 'e')).toBe('/works/w/jobs#held');
});
