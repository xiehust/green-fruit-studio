import type { Activity, LatestEpisode, ShotStage } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { findStop } from '../src/home/words.ts';

const textOf = (...shots: [ShotStage, Activity | null][]) =>
  findStop({
    shots: shots.map((_, index) => ({ id: `${index}`, number: index + 1 })),
    progress: {
      shots: shots.map(([stage, active]) => ({ stage, active, candidates: 1, reasons: [] })),
    },
  } as unknown as LatestEpisode).text;

test('首页停在哪里：只剩批量时写批量在等，有一个真的在生成才写正在生成', () => {
  expect(textOf(['selected', null], ['not_generated', 'waiting'])).toBe('剩下的镜头批量在等');
  expect(textOf(['not_generated', 'waiting'], ['no_speech', 'busy'])).toBe('剩下的镜头正在生成');
  expect(textOf(['not_generated', 'off'], ['selected', null])).toBe('剩下的镜头在等机器打开');
  expect(textOf(['not_generated', 'off'], ['not_generated', 'stalled'])).toBe(
    '剩下的镜头查不到进展，后台还在再查',
  );
  expect(textOf(['selected', null])).toBe('全部镜头都选好了');
  // 还有要人处理的镜头时，先写那一个。
  expect(textOf(['not_generated', 'waiting'], ['to_select', null])).toBe(
    '停在镜头 2：1 个候选等你选',
  );
});
