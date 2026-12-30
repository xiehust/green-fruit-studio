import { type NameReplacement, SHOT_TEXT_FIELDS, SHOT_TEXT_LABELS } from '@green-fruit/shared';
import type { NameEntry, SegmentSnapshot } from './snapshot.ts';

/** 用户填写的一段文字在哪里。 */
interface Place {
  /** 例如“镜头 3 的动作”。 */
  where: string;
  /** 来自定稿，改了要重新定稿才生效。 */
  approved: boolean;
  /** 角色的定稿里写的是他当时的称呼。这个称呼后来给了别人，在这里也仍然指他。 */
  nameThen: NameEntry | null;
}

/**
 * 逐个替换生成段里用户填写、会写进提示词的文字，返回新的一份。台词原文不在内，它必须逐字保留；
 * 地点的名称也不在内，它不写进提示词。以后加了新的文字字段，也要加到这里。
 */
export function mapTexts(
  segment: SegmentSnapshot,
  change: (text: string, place: Place) => string,
): SegmentSnapshot {
  const map = (
    text: string,
    where: string,
    approved = false,
    nameThen: NameEntry | null = null,
  ) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean && change(clean, { where, approved, nameThen });
  };
  const { location } = segment;
  return {
    ...segment,
    style: { ...segment.style, description: map(segment.style.description, '作品的画风描述') },
    time: map(segment.time, '这一场的时间和光线'),
    blocking: map(segment.blocking, '开场站位'),
    location: {
      ...location,
      description: map(location.description, `地点“${location.name}”的描述`, true),
    },
    characters: segment.characters.map(({ look, ...character }) => {
      if (!look) return { ...character, look };
      const { characterId, name } = character;
      const { characterName } = look;
      const nameThen = characterName ? { name: characterName, characterId, current: true } : null;
      const { appearance, description } = look;
      return {
        ...character,
        look: {
          ...look,
          appearance: map(appearance, `角色“${name}”的关键外貌`, true, nameThen),
          description: map(description, `造型“${name}·${look.name}”的描述`, true, nameThen),
        },
      };
    }),
    shots: segment.shots.map((shot) => ({
      ...shot,
      ...Object.fromEntries(
        SHOT_TEXT_FIELDS.map((field) => [
          field,
          map(shot[field], `镜头 ${shot.number} 的${SHOT_TEXT_LABELS[field]}`),
        ]),
      ),
      lines: shot.lines.map((line, index) => ({
        ...line,
        tone: map(line.tone, `镜头 ${shot.number} 第 ${index + 1} 句台词的语气`),
      })),
      ...(shot.english
        ? {
            english: {
              ...shot.english,
              text: map(shot.english.text, `镜头 ${shot.number} 的英文拍摄说明`),
              sound: map(shot.english.sound, `镜头 ${shot.number} 要有的声音`),
            },
          }
        : {}),
    })),
    ...(segment.previz
      ? {
          previz: {
            ...segment.previz,
            beats: segment.previz.beats.map(({ text, ...time }) => ({
              ...time,
              text: map(text, `白模第 ${time.startMs / 1000}～${time.endMs / 1000} 秒的动作`),
            })),
          },
        }
      : {}),
  };
}

/** 文字里的一处角色名。 */
export interface Mention {
  start: number;
  end: number;
  name: string;
  /** 指谁。分不清时为 null。 */
  characterId: string | null;
  /** 可能指的全部角色。 */
  owners: string[];
  /** 分不清时，可能是哪几个名字。 */
  candidates: string[];
  /** 涉及现在的称呼或别名。false 表示只是用过的旧名。 */
  current: boolean;
}

/** 比较名字时，连续的空白当作一个空格。 */
const normalize = (name: string) => name.replace(/\s+/g, ' ');

/**
 * 找出文字里的全部角色名。认作品里所有角色，不只是出场的，长的优先，
 * 所以“小雨点”不会被当成“小雨”加一个“点”。替换和检查都用它，两边不会各认各的。
 */
export function findNames(text: string, entries: readonly NameEntry[]): Mention[] {
  const names = [...new Set(entries.map(({ name }) => normalize(name)))].sort(
    (a, b) => b.length - a.length,
  );
  const mentions: Mention[] = [];
  let from = 0;
  while (from < text.length) {
    const name = names.find((one) => isNameAt(text, one, from));
    if (!name) {
      from += 1;
      continue;
    }
    let end = from + name.length;
    const candidates = [name];
    const first = ownersOf(text.slice(from, end), entries).owners;
    const owners = new Set(first);
    // 旧名里包含别人现在的称呼或别名，例如“小雨点头”里的旧名“小雨点”和现在的“小雨”，也不能猜。
    if (!ownersOf(name, entries).current) {
      for (const other of names) {
        const at = findInside(text, other, from, end);
        if (at === -1) continue;
        const inside = ownersOf(text.slice(at, at + other.length), entries);
        if (!inside.current || inside.owners.every((one) => owners.has(one))) continue;
        candidates.push(other);
        for (const one of inside.owners) owners.add(one);
      }
    }
    // 另一个名字从中间开始、伸到后面，例如“小雨点头”里的“小雨”和“雨点”，不能猜。连在一起的都算上。
    // 两个都是同一个人的名字时，指的是谁没有疑问，不用算。
    for (let start = from + 1; start < end; start += 1) {
      for (const other of names) {
        if (start + other.length <= end || !isNameAt(text, other, start)) continue;
        const others = ownersOf(text.slice(start, start + other.length), entries).owners;
        if (owners.size === 1 && others.length === 1 && owners.has(others[0] ?? '')) continue;
        candidates.push(other);
        for (const one of others) owners.add(one);
        end = start + other.length;
      }
    }
    mentions.push({
      start: from,
      end,
      name: text.slice(from, end),
      characterId: candidates.length === 1 && first.length === 1 ? (first[0] ?? null) : null,
      owners: [...owners],
      candidates,
      current: candidates.some((one) => ownersOf(one, entries).current),
    });
    from = end;
  }
  return mentions;
}

/** 名字在这一段文字里第一次出现的位置，没有时为 -1。 */
function findInside(text: string, name: string, from: number, end: number): number {
  for (let start = from; start + name.length <= end; start += 1) {
    if (isNameAt(text, name, start)) return start;
  }
  return -1;
}

/** 英文名字前后不能还是字母或数字，所以“Annie”里没有“Ann”。不分大小写。 */
function isNameAt(text: string, name: string, start: number): boolean {
  const end = start + name.length;
  if (text.slice(start, end).toLowerCase() !== name.toLowerCase()) return false;
  const letter = /[A-Za-z0-9]/;
  const joined = (left: string, right: string) => letter.test(left) && letter.test(right);
  return (
    !joined(text.charAt(start - 1), name.charAt(0)) &&
    !joined(name.charAt(name.length - 1), text.charAt(end))
  );
}

/** 写着这个名字的是谁。现在的名字优先于用过的旧名；还分不清时，大小写完全一样的优先。 */
function ownersOf(
  written: string,
  entries: readonly NameEntry[],
): { owners: string[]; current: boolean } {
  const same = entries.filter(
    ({ name }) => normalize(name).toLowerCase() === written.toLowerCase(),
  );
  const current = same.filter((entry) => entry.current);
  const preferred = current.length > 0 ? current : same;
  const exact = preferred.filter(({ name }) => normalize(name) === written);
  const chosen = exact.length > 0 ? exact : preferred;
  return {
    owners: [...new Set(chosen.map((entry) => entry.characterId))],
    current: current.length > 0,
  };
}

/** 每个出场或说话的角色在提示词里的身份。 */
export function identitiesOf(segment: SegmentSnapshot): Map<string, string> {
  return new Map(
    segment.characters.map(({ characterId }, index) => [characterId, `人物${index + 1}`]),
  );
}

/**
 * 把用户填写的文字里的角色名换成身份，换不了的保持原样：
 * - problems 要先解决：提到了没出场的角色，或者分不清是谁。
 * - notes 只提醒：旧名和一个字的名字很可能只是普通词语，拦下来会让人没法写。
 */
export function hideNames(segment: SegmentSnapshot): {
  segment: SegmentSnapshot;
  replacements: NameReplacement[];
  problems: string[];
  notes: string[];
} {
  const identities = identitiesOf(segment);
  const replacements = new Map<string, NameReplacement>();
  const problems = new Set<string>();
  const doubts = new Map<string, { places: Set<string>; approved: boolean; advice: string }>();
  const describe = nameDescriber(segment);

  const hidden = mapTexts(segment, (text, { where, approved, nameThen }) => {
    const entries = nameThen
      ? [nameThen, ...segment.names.filter(({ name }) => name !== nameThen.name)]
      : segment.names;
    let result = '';
    let from = 0;
    for (const mention of findNames(text, entries)) {
      const { start, end, name, characterId, owners, current } = mention;
      const identity = characterId && identities.get(characterId);
      const { sentence, at } = sentenceAt(text, start);
      const ordinary = [...name].length === 1 && !owners.some((one) => identities.has(one));
      if (identity) {
        record(replacements, { name, identity }, { where, sentence }, start - at);
      } else if (current && !ordinary) {
        const place = `：${sentence.replace(/[。！？!?]$/, '')}。`;
        const again = approved ? '，改完要重新定稿' : '';
        problems.add(`${where}${describe.problem(mention, place)}${again}`);
      } else {
        const { reason, advice } = describe.doubt(mention);
        const doubt = doubts.get(reason) ?? { places: new Set(), approved: false, advice };
        doubts.set(reason, doubt);
        doubt.places.add(`${where}“${sentence}”`);
        doubt.approved ||= approved;
      }
      result += text.slice(from, start) + (identity || name);
      from = end;
    }
    return result + text.slice(from);
  });
  const notes = [...doubts].map(
    ([reason, { places, approved, advice }]) =>
      `${reason}，没有替换：${[...places].join('、')}。${advice}；如果只是普通词语，不用改${approved ? '。定稿里的文字改完要重新定稿' : ''}`,
  );
  return {
    segment: hidden,
    replacements: [...replacements.values()],
    problems: [...problems],
    notes,
  };
}

/** 把一处名字是谁的、该怎么改写成文字。 */
function nameDescriber({ names, characters }: SegmentSnapshot) {
  const nameOf = (id: string) =>
    names.find((entry) => entry.characterId === id && entry.current && !entry.alias)?.name ??
    characters.find(({ characterId }) => characterId === id)?.name ??
    '';
  const isAlias = (written: string, owner: string) =>
    !names.some((entry) => entry.characterId === owner && !entry.alias && isSame(entry, written)) &&
    names.some((entry) => entry.characterId === owner && entry.alias && isSame(entry, written));
  const isSame = ({ name }: NameEntry, written: string) =>
    normalize(name).toLowerCase() === written.toLowerCase();
  /** 交叉的几个名字各是谁的。固定称呼不用说明。 */
  const choices = (candidates: string[]) =>
    candidates
      .map((one) => {
        const { owners, current } = ownersOf(one, names);
        const people = owners.map(nameOf).join('、');
        if (!current) return `“${one}”（${people}用过的名字）`;
        return owners.some((owner) => isAlias(one, owner))
          ? `“${one}”（${people}的别名）`
          : `“${one}”`;
      })
      .join('还是');

  return {
    problem({ name, characterId, owners, candidates }: Mention, place: string): string {
      if (candidates.length > 1) return `里分不清是${choices(candidates)}${place}请换个写法`;
      if (!characterId) {
        const people = owners.map((one) => `“${nameOf(one)}”`).join('还是');
        return `里的“${name}”分不清是${people}${place}请改成和称呼完全一样的写法`;
      }
      const who = isAlias(name, characterId)
        ? `“${nameOf(characterId)}”（别名“${name}”）`
        : `“${name}”`;
      return `提到了没有出场的角色${who}${place}请加进出场角色，或改写这一处`;
    },

    doubt({ name, characterId, owners, candidates, current }: Mention) {
      if (candidates.length > 1) {
        return {
          reason: `“${name}”分不清是${choices(candidates)}`,
          advice: '如果指的是其中一个，请换个写法',
        };
      }
      const people = owners.map(nameOf);
      if (!characterId) {
        return {
          reason: `“${name}”是${people.join('和')}${current ? '' : '都用过'}的名字，分不清是谁`,
          advice: '如果指的是其中一个，请改用现在的名字',
        };
      }
      const who = people[0] ?? '';
      const what = isAlias(name, characterId) ? '别名' : '称呼';
      return {
        reason: `“${name}”是${current ? `角色“${who}”的${what}` : `${who}用过的名字`}，但${who}没有出场`,
        advice: `如果指的是${who}，请加进出场角色`,
      };
    },
  };
}

function record(
  replacements: Map<string, NameReplacement>,
  { name, identity }: Pick<NameReplacement, 'name' | 'identity'>,
  { where, sentence }: { where: string; sentence: string },
  position: number,
) {
  const key = `${name} ${identity}`;
  const entry = replacements.get(key) ?? { name, identity, count: 0, places: [] };
  replacements.set(key, entry);
  entry.count += 1;
  const known = entry.places.find((one) => one.where === where && one.sentence === sentence);
  if (known) known.positions.push(position);
  else entry.places.push({ where, sentence, positions: [position] });
}

/** 这个位置所在的句子，带句末标点，以及它从哪里开始。 */
function sentenceAt(text: string, position: number): { sentence: string; at: number } {
  let at = 0;
  for (const match of text.matchAll(/[。！？!?]+\s*/g)) {
    const end = match.index + match[0].length;
    if (end > position) return { sentence: text.slice(at, end).trimEnd(), at };
    at = end;
  }
  return { sentence: text.slice(at), at };
}
