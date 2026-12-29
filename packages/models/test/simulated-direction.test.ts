import { type ShotSnapshot, VIDEO_MODELS } from '@green-fruit/models';
import { CAMERA_MOVES } from '@green-fruit/shared';
import { describe, expect, test } from 'vitest';
import { readDirection } from '../src/simulated/direction.ts';
import { line, person, segment, shot } from './fixtures.ts';

/** 用真的拼法拼出提示词，拼法改了、模拟画面看不懂时，这里会失败。每个能模拟的模型都试。 */
describe.each(VIDEO_MODELS.filter(({ simulated }) => simulated))('$label', (model) => {
  function direct(changes: Partial<ShotSnapshot>, more: Parameters<typeof segment>[0] = {}) {
    const { request } = model.prepare(
      segment({ characters: [person('阿栀'), person('陆沉')], shots: [shot(1, changes)], ...more }),
    );
    const images = request.materials.filter(({ kind }) => kind === 'image');
    return readDirection(request.prompt, images.length);
  }

  test('从提示词里认出每张图是谁、是什么用途，以及哪张是地点', () => {
    expect(direct({ cast: ['阿栀', '陆沉'] })).toEqual({
      people: [
        { front: 0, face: 1, side: 2 },
        { front: 3, face: 4, side: 5 },
      ],
      place: 6,
      size: null,
      move: null,
      rain: false,
    });
  });

  test('只画出场的人；没有人出场时只有地点', () => {
    const voice = [line('阿栀', '别走。', { offscreen: true })];
    expect(direct({ cast: ['陆沉'], lines: voice }).people).toEqual([
      { front: 3, face: 4, side: 5 },
    ]);
    expect(direct({ cast: [] })).toMatchObject({ people: [], place: 6 });
  });

  test('照着景别、运镜、站位和天气画', () => {
    const directed = direct(
      { cast: ['阿栀', '陆沉'], size: 'close', cameraMove: 'truck_left' },
      { time: '雨夜，站灯昏黄', blocking: '阿栀在右，脸朝左；陆沉在左，脸朝右' },
    );
    expect(directed).toMatchObject({ size: 'close', move: 'truck_left', rain: true });
    expect(directed.people.map(({ front }) => front)).toEqual([3, 0]);
    // 角色描述里的雨衣、台词里的雨都不算下雨。
    expect(direct({ action: '雨衣搭在椅背上' }, { time: '清晨，雨停了' }).rain).toBe(false);
  });

  test('每一种运镜都认得', () => {
    for (const move of CAMERA_MOVES) expect(direct({ cameraMove: move }).move).toBe(move);
  });
});

test('看不懂的提示词也不会失败：最后一张当作地点', () => {
  expect(readDirection('随便写的', 3)).toMatchObject({ people: [{ front: 0 }], place: 2 });
  expect(readDirection('', 0)).toMatchObject({ people: [], place: null });
});
