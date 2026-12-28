import type { VideoRequest } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { type CharacterSnapshot, prepareMinimaxH3, type SegmentSnapshot } from '../src/index.ts';
import { checkPrompt } from '../src/minimax-h3.ts';
import { line, person, picture, segment, shot } from './fixtures.ts';

const imagesOf = (request: VideoRequest) =>
  request.materials.flatMap((item) => (item.kind === 'image' ? item.mediaId : []));

/** 双人对白，两个镜头。 */
const dialogue = segment({
  time: '雨夜',
  blocking: '阿栀在左，脸朝右；陆沉在右，相距两步',
  characters: [person('阿栀'), person('陆沉')],
  shots: [
    shot(7, {
      durationMs: 4000,
      size: 'medium_close',
      cameraMove: 'static',
      action: '阿栀微抬伞沿，看着陆沉',
      eyeline: '陆沉的脸',
      cast: ['阿栀', '陆沉'],
      lines: [line('阿栀', '陆沉，你说过会等我的！', { tone: '克制' })],
    }),
    shot(8, {
      durationMs: 4000,
      cameraMove: 'arc_left',
      cast: ['陆沉'],
      lines: [line('陆沉', '我等了，整整三年……', { offscreen: true })],
    }),
  ],
});

test('只填最少内容也能生成；空的字段不会留下空的说明', () => {
  const { request, problems, notes } = prepareMinimaxH3(segment());
  expect({ problems, notes }).toEqual({ problems: [], notes: [] });
  expect(request).toMatchObject({ model: 'MiniMax-H3', durationSeconds: 5 });
  expect(request.prompt).toContain('一镜到底');
  expect(request.prompt).toContain('没有对白');
  expect(request.prompt).not.toMatch(/@音频|机位|构图：|语气|：。|。。|undefined|null/);
});

test('双人两个镜头：台词逐字保留，角色名换成固定身份，时间首尾相接', () => {
  const { request, problems } = prepareMinimaxH3(dialogue);
  expect(problems).toEqual([]);
  expect(request.durationSeconds).toBe(8);
  const process = request.prompt.slice(request.prompt.indexOf('【画面过程说明】')).split('\n');
  expect(process.slice(1, 5)).toEqual([
    '0–4 秒：近景。画面里有人物1、人物2。人物1微抬伞沿，看着人物2。视线落点：人物2的脸。固定镜头，机位和画面范围都不动。',
    '0.3 秒到 1.8 秒，人物1开口说：“陆沉，你说过会等我的！”语气：克制。口型跟随 @音频1，嘴部没有遮挡。其他人闭着嘴听。',
    '4–8 秒：切镜。画面里有人物2。起风。镜头缓慢向左平移，同时向右摇。',
    '4.3 秒到 5.8 秒，人物2的画外音：“我等了，整整三年……”画面里的人都闭着嘴，不对口型。',
  ]);
  expect(request.prompt).toContain('开场站位：人物1在左，脸朝右；人物2在右，相距两步。');
  // 名字只出现在台词里。
  expect(request.prompt.replace(/“[^”]*”/g, '')).not.toMatch(/阿栀|陆沉/);
  expect(request.materials.at(-1)).toMatchObject({ kind: 'audio' });
});

test('长的名字先认，不会换错；同一个名字里的字不会再换一次', () => {
  const { request, problems } = prepareMinimaxH3(
    segment({
      characters: [person('阿栀'), person('阿栀娘')],
      names: ['阿栀', '阿栀娘'].map((name) => ({ name, characterId: name, current: true })),
      shots: [shot(1, { cast: ['阿栀', '阿栀娘'], action: '阿栀娘拉住阿栀' })],
    }),
  );
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('人物2拉住人物1');
});

test('图片编号和发送顺序一致，同一个人的图连在一起', () => {
  const { request } = prepareMinimaxH3(dialogue);
  expect(imagesOf(request)).toEqual([
    ...['阿栀正面', '阿栀脸部', '阿栀侧面'],
    ...['陆沉正面', '陆沉脸部', '陆沉侧面'],
    '站台全景',
  ]);
  expect(request.prompt).toContain('@图片4（正面）、@图片5（脸部特写）、@图片6（侧面）是人物2');
  expect(request.prompt).toContain('@图片7（全景）是场景参考');
});

test('图片超过 9 张时先少带侧面，并说明少了哪些；每个人都有正面和脸部', () => {
  const { request, problems, notes } = prepareMinimaxH3(
    segment({
      characters: [person('阿栀'), person('陆沉'), person('林晚')],
      shots: [shot(1, { cast: ['阿栀', '陆沉', '林晚'], action: '阿栀、陆沉和林晚并排站着' })],
    }),
  );
  expect(problems).toEqual([]);
  expect(imagesOf(request)).toHaveLength(9);
  expect(imagesOf(request)).toContain('林晚脸部');
  expect(notes).toEqual(['参考图最多 9 张，这次没有带：林晚·校服 侧面']);
});

test('连正面图都放不下时不能提交', () => {
  const names = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬'];
  const { problems } = prepareMinimaxH3(
    segment({
      characters: names.map(person),
      shots: [shot(1, { cast: names })],
      names: names.map((name) => ({ name, characterId: name, current: true })),
    }),
  );
  expect(problems).toEqual(['参考图放不下全部人物，壬没有图。请减少同场的角色']);
});

test('地点的其他角度只在免费的 5 张以内带上', () => {
  const { location } = segment();
  const images = [
    ...location.images,
    ...['a', 'b', 'c', 'd'].map((id) => picture(id, 'other' as const)),
  ];
  const withPeople = (characters: CharacterSnapshot[]) =>
    imagesOf(
      prepareMinimaxH3(
        segment({
          location: { ...location, images },
          characters,
          shots: [shot(1, { cast: characters.map(({ name }) => name) })],
        }),
      ).request,
    );
  expect(withPeople([])).toHaveLength(5);
  expect(withPeople([person('阿栀')])).toHaveLength(5);
  expect(withPeople([person('阿栀'), person('陆沉')])).toHaveLength(7);
});

test.each<[string, SegmentSnapshot, string]>([
  [
    '太短',
    segment({ shots: [shot(1, { durationMs: 3000 })] }),
    '现在是 3 秒。请把时长改成 4，多出的部分以后裁掉',
  ],
  [
    '太长',
    segment({ shots: [shot(1, { durationMs: 8000 }), shot(2, { durationMs: 8000 })] }),
    '镜头 1、2 合起来现在是 16 秒。请把总时长改成 15，或者拆成几个镜头',
  ],
  ['不是整数秒', segment({ shots: [shot(1, { durationMs: 4500 })] }), '请把时长改成 5'],
  [
    '台词装不下',
    segment({
      characters: [person('阿栀')],
      shots: [shot(3, { cast: ['阿栀'], lines: [line('阿栀', '很长的话', { durationMs: 4600 })] })],
    }),
    '镜头 3 的台词要 5.1 秒才说得完，镜头只有 5 秒。请把时长改成 6，或减少台词',
  ],
  [
    '在画面里说话却没有出场',
    segment({
      characters: [{ ...person('阿栀'), look: null }],
      shots: [shot(1, { lines: [line('阿栀', '你好')] })],
    }),
    '阿栀有台词但没有出场',
  ],
  [
    '提到了没有出场的角色',
    segment({ shots: [shot(1, { action: '桌上放着林晚的信' })] }),
    '提到了没有出场的角色“林晚”',
  ],
  [
    '提示词太长',
    segment({ shots: Array.from({ length: 8 }, (_, i) => shot(i, { action: '走'.repeat(1000) })) }),
    '最多 7000 个',
  ],
  [
    '图片太窄长',
    segment({
      location: {
        ...segment().location,
        images: [{ id: 'a', purpose: 'wide', width: 3000, height: 1000 }],
      },
    }),
    '长边不能超过短边的 2.5 倍',
  ],
  [
    '图片太小',
    segment({
      location: {
        ...segment().location,
        images: [{ id: 'a', purpose: 'wide', width: 250, height: 400 }],
      },
    }),
    '宽和高都至少要 256 像素',
  ],
  [
    '用户自己写了素材编号',
    segment({ shots: [shot(1, { action: '参考 @图片9 的姿势' })] }),
    '镜头 1 的动作里写了“@图片9”：参考 @图片9 的姿势。素材编号由系统填写，这一次没有这个编号，请删掉',
  ],
])('有问题时不能提交，并说明原因：%s', (_name, input, reason) => {
  expect(prepareMinimaxH3(input).problems.join('\n')).toContain(reason);
});

test('时长不对、又装不下台词时，只给一个够用的时长', () => {
  const problemsOf = (...shots: { durationMs: number; needs: number }[]) =>
    prepareMinimaxH3(
      segment({
        characters: [person('阿栀')],
        shots: shots.map(({ durationMs, needs }, index) =>
          shot(index + 1, {
            durationMs,
            cast: ['阿栀'],
            // 开口前和说完后另外要留 0.5 秒。
            lines: [line('阿栀', `第 ${index + 1} 句`, { durationMs: needs - 500 })],
          }),
        ),
      }),
    ).problems;
  expect(problemsOf({ durationMs: 4500, needs: 8200 })).toEqual([
    '镜头 1 的台词要 8.2 秒才说得完，镜头只有 4.5 秒。请把时长改成 9，或减少台词',
  ]);
  expect(problemsOf({ durationMs: 2000, needs: 2600 })).toEqual([
    '镜头 1 的台词要 2.6 秒才说得完，镜头只有 2 秒。请把时长改成 4，或减少台词',
  ]);
  // 加长到模型的上限也装不下，先减台词，不让人白改一次时长。
  expect(problemsOf({ durationMs: 4500, needs: 16_000 })).toEqual([
    '镜头 1 的台词要 16 秒才说得完，镜头只有 4.5 秒。请减少台词，或把它们分到几个镜头里',
  ]);
  // 几个带小数的时长加起来正好是整数。
  expect(
    problemsOf(...[1100, 2200, 1700].map((durationMs) => ({ durationMs, needs: 1000 }))),
  ).toEqual([]);
  // 照第一条改好镜头 1，合起来仍不是整数秒，所以第二条按改好之后算。
  expect(problemsOf({ durationMs: 2000, needs: 6100 }, { durationMs: 2500, needs: 1000 })).toEqual([
    'MiniMax H3 只能生成 4 到 15 的整数秒，镜头 1、2 合起来现在是 4.5 秒。请把总时长改成 10',
    '镜头 1 的台词要 6.1 秒才说得完，镜头只有 2 秒。请把时长改成 7，或减少台词',
  ]);
});

test('台词刚好装得下时没有问题', () => {
  const { problems } = prepareMinimaxH3(
    segment({
      characters: [person('阿栀')],
      shots: [shot(1, { cast: ['阿栀'], lines: [line('阿栀', '好', { durationMs: 4500 })] })],
    }),
  );
  expect(problems).toEqual([]);
});

test('检查只看拼好的文字：台词、时间、编号被改动都能查出来', () => {
  const { request } = prepareMinimaxH3(dialogue);
  expect(checkPrompt(dialogue, request)).toEqual([]);
  const tamper = (from: string, to: string) => {
    expect(request.prompt).toContain(from);
    return checkPrompt(dialogue, {
      ...request,
      prompt: request.prompt.replaceAll(from, to),
    }).join();
  };
  expect(tamper('等我的！', '等我的。')).toContain('缺少这句台词');
  expect(tamper('4–8 秒：', '4.5–8 秒：')).toContain('没有首尾相接');
  expect(tamper('4–8 秒：', '4–9 秒：')).toContain('总时长和请求的 8 秒不一致');
  expect(tamper('@图片7', '@图片8')).toContain('图片编号');
  expect(tamper('@音频1', '音频')).toContain('音频编号');
  expect(tamper('人物1微抬伞沿', '阿栀微抬伞沿')).toContain('漏进了角色名：阿栀');

  const swapped = {
    ...dialogue,
    shots: dialogue.shots.map((one, index) => ({
      ...one,
      lines: dialogue.shots[1 - index]?.lines ?? [],
    })),
  };
  expect(checkPrompt(swapped, request).join()).toContain('先后不对');
});
