import { readAnswer, writeBreakdownRequest } from '@green-fruit/models';
import { createSimulatedTextModel } from '@green-fruit/models/simulated-text';
import {
  type BreakdownContent,
  type BreakdownOperation,
  CAMERA_MOVES,
  checkBreakdown,
  findDamage,
  type KnownSettings,
  linesOf,
  lineText,
  readSource,
  SCENE_SETTINGS,
  type ScriptSource,
  SHOT_SIZES,
  shotsOf,
  splitEpisodes,
} from '@green-fruit/shared';
import { expect } from 'vitest';
import { createRandom, type Random, randomScript } from './random.ts';
import { SCRIPTS } from './scripts.ts';

export const NOTHING_KNOWN: KnownSettings = { characters: [], locations: [] };
export const LIMITS = { minMs: 4000, maxMs: 15_000 };

/** 模拟模型对这一集的回答。 */
export async function simulatedAnswer(source: ScriptSource): Promise<unknown> {
  const request = writeBreakdownRequest({ source, known: NOTHING_KNOWN });
  return (await createSimulatedTextModel({ delayMs: 0 }).generateJson(request)).value;
}

export async function breakDown(paragraphs: string[]) {
  const source = readSource(paragraphs);
  const { content, problems } = readAnswer(source, '', await simulatedAnswer(source));
  return { source, content, problems };
}

export const check = (source: ScriptSource, content: BreakdownContent, known = NOTHING_KNOWN) =>
  checkBreakdown({ source, content, known, limits: LIMITS });

/**
 * 找出没有交代去处的原文：每一段要么在镜头里，要么标成“不要”，要么被列出来；按格式认出的台词，
 * 要么有镜头念，要么被列出来，要么主人说过不是台词。应该总是空的。
 */
export function findLost(source: ScriptSource, content: BreakdownContent): string[] {
  const listed = new Set(check(source, content).flatMap((issue) => issue.paragraphs));
  const dismissed = content.dismissed.flatMap((key) => key.match(/\d+/g)?.map(Number) ?? []);
  const inShots = new Set(shotsOf(content).flatMap((shot) => shot.paragraphs));
  return source.infos.flatMap(({ kind, speech }, index) => {
    const number = index + 1;
    if (kind !== 'dialogue' && kind !== 'text') return [];
    if (content.skipped.includes(number) || listed.has(number) || dismissed.includes(number)) {
      return [];
    }
    if (!inShots.has(number)) return [`第 ${number} 段没有去处`];
    const text = source.paragraphs[index] ?? '';
    const spoken = linesOf(content).filter((line) => line.paragraph === number);
    return speech.flatMap(({ start, end }) => {
      const left = [...text].length
        ? Array.from({ length: end - start }, (_, offset) => start + offset).filter(
            (at) => !spoken.some((line) => line.start <= at && at < line.end),
          )
        : [];
      const words = left.map((at) => text.charAt(at)).join('');
      return /[\p{L}\p{N}]/u.test(words) ? [`第 ${number} 段的台词少了“${words}”`] : [];
    });
  });
}

/** 随机的一个编辑操作，编号大多是存在的，偶尔不存在。 */
export function randomOperation(
  random: Random,
  source: ScriptSource,
  content: BreakdownContent,
): BreakdownOperation {
  const { pick, int, chance } = random;
  const idOf = (items: readonly { id: string }[]) =>
    items.length === 0 || chance(0.02) ? 'shot999999' : pick(items).id;
  const shotId = () => idOf(shotsOf(content));
  const sceneId = () => idOf(content.scenes);
  const lineId = () => idOf(linesOf(content));
  const characterId = () => idOf(content.characters);
  const paragraph = () => 1 + int(source.paragraphs.length + (chance(0.05) ? 3 : 0));
  const offset = (number: number) => int((source.paragraphs[number - 1]?.length ?? 0) + 1);
  const name = () => pick(['阿栀', '小栀', '陆沉', '老王', '新人', '𠮷野', 'Mary', '某某']);
  const siblings = (id: string) => content.scenes.find((scene) => scene.id === id)?.shots ?? [];
  const after = (items: readonly { id: string }[]) => (chance(0.3) ? null : idOf(items));
  const at = paragraph();
  const scene = sceneId();
  const owner = pick([...content.characters, { id: 'character999', aliases: [] }]);
  const alias = owner.aliases[0]?.name ?? name();

  return pick<() => BreakdownOperation>([
    () => ({ type: 'edit_title', title: name() }),
    () => ({ type: 'add_scene', after: after(content.scenes), location: name() }),
    () => ({
      type: 'edit_scene',
      sceneId: scene,
      changes: { location: name(), time: '夜', setting: pick([...SCENE_SETTINGS, null]) },
    }),
    () => ({ type: 'split_scene', shotId: shotId() }),
    () => ({ type: 'merge_scene', sceneId: scene }),
    () => ({ type: 'move_scene', sceneId: scene, after: after(content.scenes) }),
    () => ({ type: 'remove_scene', sceneId: scene }),
    () => ({
      type: 'add_shot',
      sceneId: scene,
      after: after(siblings(scene)),
      paragraphs: chance(0.3) ? [] : [at],
    }),
    () => ({
      type: 'edit_shot',
      shotId: shotId(),
      changes: {
        action: chance(0.2) ? '' : `${name()}抬头`,
        size: pick(SHOT_SIZES),
        cameraMove: pick(CAMERA_MOVES),
        durationMs: 100 * (1 + int(200)),
        cast: random.some(
          content.characters.map((character) => character.id),
          0.5,
        ),
      },
    }),
    () => ({ type: 'split_shot', shotId: shotId(), paragraph: at, at: offset(at) }),
    () => {
      const shot = pick([...shotsOf(content), { id: 'shot999999', paragraphs: [1] }]);
      const number = shot.paragraphs.length > 0 ? pick(shot.paragraphs) : 1;
      return { type: 'split_shot', shotId: shot.id, paragraph: number, at: offset(number) };
    },
    () => ({ type: 'merge_shot', shotId: shotId() }),
    () => ({
      type: 'move_shot',
      shotId: shotId(),
      sceneId: scene,
      after: after(siblings(scene)),
    }),
    () => ({ type: 'remove_shot', shotId: shotId() }),
    () => ({ type: 'place_paragraphs', paragraphs: [at], shotId: shotId() }),
    () => ({ type: 'unplace_paragraph', paragraph: at, shotId: shotId() }),
    () => ({ type: 'skip_paragraphs', paragraphs: [at], skipped: chance(0.6) }),
    () => ({
      type: 'add_line',
      shotId: shotId(),
      paragraph: at,
      start: offset(at),
      end: offset(at),
      characterId: chance(0.5) ? null : characterId(),
    }),
    () => ({
      type: 'edit_line',
      lineId: lineId(),
      changes: { characterId: chance(0.2) ? null : characterId(), offscreen: chance(0.5) },
    }),
    () => ({ type: 'move_line', lineId: lineId(), shotId: shotId() }),
    () => ({ type: 'remove_line', lineId: lineId() }),
    () => ({ type: 'add_character', name: name() }),
    () => ({ type: 'rename_character', characterId: characterId(), name: name() }),
    () => ({ type: 'merge_characters', from: characterId(), into: characterId() }),
    () => ({ type: 'add_alias', characterId: characterId(), alias: name() }),
    () => ({ type: 'separate_alias', characterId: owner.id, alias }),
    () => ({ type: 'remove_character', characterId: characterId() }),
    () => ({ type: 'edit_props', props: [name()] }),
  ])();
}

/** 自己写的剧本，加上随机的。 */
export const RANDOM_EPISODES = [
  ...Object.values(SCRIPTS),
  ...Array.from({ length: 80 }, (_, seed) => randomScript(createRandom(seed))),
].flatMap((text) => splitEpisodes(text).slice(0, 1));

/** 每次改完都应该成立。 */
export function expectSound(source: ScriptSource, content: BreakdownContent, where: unknown) {
  expect([where, findDamage(source, content)]).toEqual([where, []]);
  expect([where, findLost(source, content)]).toEqual([where, []]);
  // 台词按原文的位置接起来，就是原文里的字，没有重复。
  for (const line of linesOf(content)) {
    expect(source.paragraphs[line.paragraph - 1]).toContain(lineText(source, line));
  }
}
