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
import { MARKED_SCRIPTS } from './marked-scripts.ts';
import { createRandom, type Random, randomScript } from './random.ts';
import { SCRIPTS } from './scripts.ts';

export const NOTHING_KNOWN: KnownSettings = { characters: [], locations: [] };
export const LIMITS = { minMs: 4000, maxMs: 15_000, stepMs: 1000 };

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

/** 是不是一个有内容的字。由两个单位组成的字，算在前一个上。 */
const isWord = (text: string, at: number) =>
  /^[\p{L}\p{N}]/u.test(String.fromCodePoint(text.codePointAt(at) ?? 0));
const BRACKETS: Record<string, string> = { '（': '）', '(': ')', '【': '】', '[': ']' };
const QUOTES: Record<string, string> = { '“': '”', '「': '」', '『': '』', '"': '"' };

/** 每个字是不是在成对的符号里面。没有合上的引号算到结尾，没有合上的括号不算。 */
function insideOf(text: string, pairs: Record<string, string>, open: boolean): boolean[] {
  const inside = Array.from(text, () => false).concat(
    Array.from({ length: text.length - Array.from(text).length }, () => false),
  );
  for (let at = 0; at < text.length; at += 1) {
    const close = pairs[text[at] ?? ''];
    if (!close) continue;
    const found = text.indexOf(close, at + 1);
    const nested =
      !open &&
      Object.keys(pairs).some(
        (one) => text.indexOf(one, at + 1) < found && text.indexOf(one, at + 1) !== -1,
      );
    if (found === -1 ? !open : nested) continue;
    const end = found === -1 ? text.length : found;
    for (let index = at + 1; index < end; index += 1) inside[index] = true;
    at = end;
  }
  return inside;
}

/**
 * 逐个字对账，找出不声不响消失的字，应该总是空的。这里不用被测的代码，自己看原文：每个有内容的字
 * 都要有人念，或者是台词前面的称呼、括号里的动作、镜头里的叙述，或者被列出来问主人，或者主人和
 * 模型写明不要。标题和人物表里的字，要能在场的地点、时间或者角色的称呼里找到。
 */
export function findLost(source: ScriptSource, content: BreakdownContent): string[] {
  const issues = check(source, content);
  const listed = new Map<number, string[]>();
  for (const issue of issues) {
    const add = (paragraph: number, words: string) =>
      listed.set(paragraph, [...(listed.get(paragraph) ?? []), words]);
    if (issue.code === 'uncovered') {
      for (const [at, paragraph] of issue.paragraphs.entries()) {
        add(paragraph, issue.words?.[at] ?? '');
      }
    } else {
      for (const words of issue.words ?? []) add(issue.paragraphs[0] ?? 0, words);
    }
    for (const { paragraph, text, words = [text] } of issue.items ?? []) {
      for (const one of words) add(paragraph, one);
    }
  }
  const answered = new Set(
    content.dismissed.flatMap((key) => {
      const paragraph = /^(?:missing|possible)_line:(\d+)/.exec(key)?.[1];
      // 主人同意了模型说的“不是台词”。
      if (key.startsWith('not_dialogue:')) return content.notDialogue;
      return paragraph ? [Number(paragraph)] : [];
    }),
  );
  const placed = new Set(shotsOf(content).flatMap((shot) => shot.paragraphs));
  const places = content.scenes.flatMap(({ location, time }) => [location, time]);
  const people = content.characters.flatMap(({ name, aliases }) => [
    name,
    ...aliases.map((one) => one.name),
  ]);

  return source.paragraphs.flatMap((text, index) => {
    const number = index + 1;
    if (content.skipped.includes(number)) return [];
    const shown = Array.from({ length: text.length }, () => false);
    for (const words of listed.get(number) ?? []) {
      for (let at = text.indexOf(words); at !== -1; at = text.indexOf(words, at + 1)) {
        shown.fill(true, at, at + words.length);
      }
    }
    const missing = (isFine: (at: number) => boolean) => {
      const lost = Array.from({ length: text.length }, (_, at) => at)
        .filter((at) => isWord(text, at) && !shown[at] && !isFine(at))
        .map((at) => text[at])
        .join('');
      return lost === '' ? [] : [`第 ${number} 段的“${lost}”没有去处：“${text}”`];
    };
    if (!placed.has(number)) {
      // 标题和人物表：每个词都记在别处，或者是编号、日夜、内外景。
      const known = new Set<number>();
      for (const { 0: token, index: from } of text.matchAll(/[\p{L}\p{N}]+/gu)) {
        const isKnown =
          people.includes(token) ||
          places.some((one) => one.includes(token)) ||
          /^(?:第?[\d０-９零一二三四五六七八九十]+[场場集幕]?|EP\d+|INT|EXT|DAY|NIGHT|[日夜晨]|清晨|早晨|深夜|黄昏|傍晚|白天|雨夜|次日|当晚|当晚|次日清晨|[内外內]景?|场景.?|人物|角色|时间|地点)$/.test(
            token,
          );
        if (isKnown) for (let at = 0; at < token.length; at += 1) known.add(from + at);
      }
      const isTitle = /^\s*(?:第\s*\S{1,4}\s*集|EP)/.test(text);
      return missing((at) => isTitle || known.has(at));
    }
    if (answered.has(number)) return [];

    const lines = linesOf(content)
      .filter((line) => line.paragraph === number)
      .sort((a, b) => a.start - b.start);
    const spoken = (at: number) => lines.some((line) => line.start <= at && at < line.end);
    const quoted = insideOf(text, QUOTES, true);
    // 里面有冒号的括号，例如“（旁白：三年前……）”，不是动作。
    const aside = insideOf(
      text.replace(/[（(【[][^）)】\]]*[：:][^）)】\]]*[）)】\]]/g, (one) =>
        ' '.repeat(one.length),
      ),
      BRACKETS,
      false,
    );
    const isColon = (at: number) =>
      /[：:]/.test(text[at] ?? '') &&
      !quoted[at] &&
      !text.startsWith('//', at + 1) &&
      !/^\s*\d{1,2}[：:]\d\d(?!\d)/.test(at < 5 ? text.slice(0, at + 4) : '');
    /** 台词前面的“老周：”，说话的人写在里面，或者还不知道是谁。 */
    const leads = lines.map((line, at) => {
      const from = lines[at - 1]?.end ?? 0;
      const before = text.slice(from, line.start);
      const end = before.search(/[：:][^：:\p{L}\p{N}]*(?:（[^（）]*）\s*[“「]?)?$/u);
      if (end === -1) return null;
      const start = before.slice(0, end).search(/[^。！？!?…；;”」』"]*$/);
      const speaker = content.characters.find((one) => one.id === line.characterId);
      const names = speaker
        ? [speaker.name, ...speaker.written, ...speaker.aliases.map((one) => one.name)]
        : [''];
      const label = before.slice(start, end);
      return names.some((name) => label.includes(name)) ? [from + start, from + end] : null;
    });
    const isLead = (at: number) =>
      leads.some((lead) => lead && (lead[0] ?? 0) <= at && at < (lead[1] ?? 0));
    /** 用一段空白代替冒号的，前面是称呼。 */
    const spaced = /^\s*[^\s\p{P}]{1,8}(?:　|\t| {2})\s*/u.exec(text)?.[0].length ?? 0;
    const colonPlaces = Array.from({ length: text.length }, (_, at) => at).filter(isColon);
    /** 冒号后面不是一整句带引号的话，所以后面全都在说话。 */
    const free = colonPlaces.find((at) => {
      const rest = text
        .slice(at + 1)
        .replace(/^(?:[\s*_]|（[^（）：]*）|\([^():]*\)|【[^【】：]*】)*/, '');
      const close = QUOTES[rest[0] ?? ''];
      if (!close) return true;
      const end = rest.indexOf(close, 1);
      return end !== -1 && !/[。！？!?…~～—，,；;][\s’'』」]*$/.test(rest.slice(1, end));
    });
    /** 台词伸到了引号外面。 */
    const isWide = lines.some((line) =>
      Array.from({ length: line.end - line.start }, (_, at) => line.start + at).some(
        (at) => isWord(text, at) && !quoted[at],
      ),
    );
    const hasMarks = colonPlaces.length > 0 || quoted.some(Boolean);
    const start = spaced - 1;
    const from = isWide ? (colonPlaces[0] ?? start) : (free ?? text.length);
    /** “陆沉指着“归鸟”的招牌：”冒号前面引号里的一个词，是动作的一部分。 */
    const isNoun = (at: number) => {
      if (!quoted[at] || at > (colonPlaces[0] ?? -1)) return false;
      const end = quoted.indexOf(false, at);
      return !/[。！？!?…~～—，,；;][\s’'』」]*$/.test(text.slice(at, end));
    };
    return missing((at) => {
      if (spoken(at) || aside[at] || isLead(at) || isNoun(at)) return true;
      if (quoted[at] || at > from) return false;
      // 没有冒号也没有引号：前面的称呼之外，念了一部分的就都要念。
      return hasMarks || at < spaced || (lines.length === 0 && spaced === 0);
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
  ...Object.values(MARKED_SCRIPTS).map(({ lines }) => lines.map(({ t }) => t).join('\n')),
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
