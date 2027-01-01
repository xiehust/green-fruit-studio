import { type StyleType, styleReminder } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import {
  joinPrompt,
  type OpeningFigure,
  openingPrompt,
  platePrompt,
  recipeOf,
  type SegmentSnapshot,
  VIDEO_MODELS,
  videoModelId,
} from '../src/index.ts';
import { line, person, segment, shot } from './fixtures.ts';

/*
 * 画风会写进哪些提示词。二维的动漫和真人的一个字都不能变：已经照它出过图、拍过的作品，变了就前后接不上。
 * 真的要改写法时，看过不同之后用 -u 更新。
 */

const figure = (name: string, own: Partial<OpeningFigure> = {}): OpeningFigure => ({
  ...{ name, color: 'tan', pose: 'stand', isOwnPose: false, appearance: '黑发', look: '白衬衫' },
  images: 2,
  ...own,
});
const people = [
  figure('阿栀'),
  figure('陆沉', { color: 'navy', images: 1, pose: 'sit', item: 'jar' }),
];

function promptsOf(type: StyleType, description: string): Record<string, string> {
  const style = { type, description };
  const texts: Record<string, string> = {};
  for (const side of ['front', 'back'] as const) {
    for (const isFrontOwn of [false, true]) {
      texts[`空景 ${side} ${isFrontOwn}`] = platePrompt({
        ...{ side, isFrontOwn, time: '黄昏', note: '把伞拿走', style },
      });
    }
  }
  for (const hasOwnPlate of [false, true]) {
    const wish = { action: '阿栀伸手', style, hasOwnPlate };
    for (const count of [0, 1, 2]) {
      texts[`开场图 ${count} 人 ${hasOwnPlate}`] = openingPrompt({
        ...{ ...wish, people: people.slice(0, count), note: count === 0 ? '' : '伞是收着的' },
      });
    }
  }
  for (const target of ['sheet', 'wide', 'other'] as const) {
    const { layouts, finish, avoid } = recipeOf(target, style);
    texts[`出图 ${target}`] = joinPrompt({
      ...{ layout: layouts.woman, description: '', finish, avoid },
    });
  }
  const cast = ['阿栀', '陆沉'];
  const english = { text: '阿栀 turns her head.', sound: 'rain on the roof' };
  const filmed: Record<string, SegmentSnapshot> = {
    有台词: segment({
      ...{ style, time: '雨夜', characters: cast.map(person) },
      shots: [shot(7, { size: 'wide', cast, lines: [line('阿栀', '你来了。')] })],
    }),
    没有人: segment({ style }),
  };
  // 模拟的用的是同一份写法。
  for (const model of VIDEO_MODELS.filter(({ simulated }) => !simulated)) {
    const own: Record<string, SegmentSnapshot> = { ...filmed };
    if (model.opensFrom) {
      own.从开场图 = segment({
        ...{ style, characters: cast.map(person), shots: [shot(7, { cast, english })] },
        opening: { jobId: 'job', number: 2, mediaId: 'opening', plate: 'plate', people: cast },
      });
    }
    for (const [name, content] of Object.entries(own)) {
      texts[`${videoModelId(model)} ${name}`] = model.prepare(content).request.prompt;
    }
    if (!model.sound) continue;
    const { writeField, writeBed, writeVoice } = model.sound;
    const sounds = ['rain'];
    texts[`${videoModelId(model)} 现场声`] = writeField({ sounds, styleType: type });
    texts[`${videoModelId(model)} 环境声`] = writeBed({
      ...{ sound: 'rain', aspectRatio: '9:16', styleType: type },
    });
    texts[`${videoModelId(model)} 重说`] = writeVoice({
      ...{ sounds, speakerId: '甲', styleType: type, aspectRatio: '9:16' },
      lines: [
        {
          ...{ lineId: 'a', characterId: '甲', text: '你来了', tone: '', offscreen: false },
          ...{ startMs: 500, endMs: 1500 },
        },
      ],
    });
  }
  return texts;
}

test('二维的动漫和真人的提示词一个字都没有变', () => {
  for (const [type, description] of [
    ['anime', '清爽的赛璐璐'],
    ['realistic', '自然光'],
  ] as const) {
    expect(promptsOf(type, description)).toMatchSnapshot(`${type} ${description}`);
  }
});

test('三维动画：每一处都写明是三维的，没有一处写成二维或者照片', () => {
  const texts = Object.entries(promptsOf('anime_3d', '三维建模，材质细腻'));
  const plain = promptsOf('anime', '三维建模，材质细腻');
  expect(texts.length).toBeGreaterThan(20);
  for (const [name, text] of texts) {
    // 换一个角度的照着图1 画，只管布局。
    if (name !== '出图 other' || text !== plain[name]) {
      expect(text, name).toMatch(/3D animated feature film|三维动画电影/);
    }
    expect(text, name).not.toMatch(/two-dimensional|anime film|赛璐璐|二维动漫|日本动画/);
    expect(text.replace(/(不是|不要|not a |never )[^，。；,.]*/g, ''), name).not.toMatch(
      /二维|手绘|flat drawing|photorealistic|照片|实拍/,
    );
  }
});

test('选了动漫、写着三维时提醒；写着不要三维的、选了三维的不提醒', () => {
  for (const text of ['3D 动画电影质感', '三维建模的角色，不是二维手绘']) {
    expect(styleReminder('anime', text), text).toContain('三维动画');
    expect(styleReminder('anime_3d', text)).toBe('');
    expect(styleReminder('realistic', text)).toBe('');
  }
  for (const text of ['', '清爽的赛璐璐', '二维手绘，不要三维建模', '不是 3D']) {
    expect(styleReminder('anime', text), text).toBe('');
  }
});
