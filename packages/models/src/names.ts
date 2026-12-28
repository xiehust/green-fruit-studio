import { type NameReplacement, SHOT_TEXT_FIELDS, SHOT_TEXT_LABELS } from '@green-fruit/shared';
import type { NameEntry, SegmentSnapshot } from './snapshot.ts';

/** 用户填写的一段文字在哪里。 */
interface Place {
  /** 例如“镜头 3 的动作”。 */
  where: string;
  /** 来自定稿，改了要重新定稿才生效。 */
  approved: boolean;
}

/**
 * 逐个替换生成段里用户填写、会写进提示词的文字，返回新的一份。台词原文不在内，它必须逐字保留；
 * 地点的名称也不在内，它不写进提示词。以后加了新的文字字段，也要加到这里。
 */
export function mapTexts(
  segment: SegmentSnapshot,
  change: (text: string, place: Place) => string,
): SegmentSnapshot {
  const map = (text: string, where: string, approved = false) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean && change(clean, { where, approved });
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
    characters: segment.characters.map(({ look, ...character }) => ({
      ...character,
      look: look && {
        ...look,
        appearance: map(look.appearance, `角色“${character.name}”的关键外貌`, true),
        description: map(look.description, `造型“${character.name}·${look.name}”的描述`, true),
      },
    })),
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
    })),
  };
}

/** 文字里的一处角色名。 */
export interface Mention {
  start: number;
  end: number;
  name: string;
  /** 指谁。分不清时为 null。 */
  characterId: string | null;
  /** 分不清时，可能是哪几个名字。 */
  candidates: string[];
}

/**
 * 找出文字里的全部角色名。认作品里所有角色，不只是出场的，长的优先，
 * 所以“小雨点”不会被当成“小雨”加一个“点”。替换和检查都用它，两边不会各认各的。
 */
export function findNames(text: string, entries: readonly NameEntry[]): Mention[] {
  const names = [...new Set(entries.map(({ name }) => name.replace(/\s+/g, ' ')))].sort(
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
    // 另一个名字从中间开始、伸到后面，例如“小雨点头”里的“小雨”和“雨点”，不能猜。连在一起的都算上。
    let end = from + name.length;
    const candidates = [name];
    for (let start = from + 1; start < end; start += 1) {
      for (const other of names) {
        if (start + other.length <= end || !isNameAt(text, other, start)) continue;
        candidates.push(other);
        end = start + other.length;
      }
    }
    const written = text.slice(from, end);
    // 交叉时，连起来的字不是任何人的名字，结果就是认不出来。
    const owners = ownersOf(written, entries);
    mentions.push({
      start: from,
      end,
      name: written,
      characterId: owners.length === 1 ? (owners[0] ?? null) : null,
      candidates,
    });
    from = end;
  }
  return mentions;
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

/** 现在的名字优先于用过的旧名；还分不清时，大小写完全一样的优先。 */
function ownersOf(written: string, entries: readonly NameEntry[]): string[] {
  const same = entries.filter(
    ({ name }) => name.replace(/\s+/g, ' ').toLowerCase() === written.toLowerCase(),
  );
  const current = same.filter((entry) => entry.current);
  const preferred = current.length > 0 ? current : same;
  const exact = preferred.filter(({ name }) => name.replace(/\s+/g, ' ') === written);
  return [...new Set((exact.length > 0 ? exact : preferred).map((entry) => entry.characterId))];
}

/** 每个出场或说话的角色在提示词里的身份。 */
export function identitiesOf(segment: SegmentSnapshot): Map<string, string> {
  return new Map(
    segment.characters.map(({ characterId }, index) => [characterId, `人物${index + 1}`]),
  );
}

/** 把用户填写的文字里的角色名换成身份。没有出场的、分不清的保持原样，列为问题。 */
export function hideNames(segment: SegmentSnapshot): {
  segment: SegmentSnapshot;
  replacements: NameReplacement[];
  problems: string[];
} {
  const identities = identitiesOf(segment);
  const replacements = new Map<string, NameReplacement>();
  const problems = new Set<string>();

  const hidden = mapTexts(segment, (text, { where, approved }) => {
    let result = '';
    let from = 0;
    for (const mention of findNames(text, segment.names)) {
      const { start, end, name, characterId, candidates } = mention;
      const identity = characterId && identities.get(characterId);
      const { sentence, at } = sentenceAt(text, start);
      if (identity) {
        record(replacements, { name, identity }, { where, sentence }, start - at);
      } else {
        const place = `：${sentence.replace(/[。！？!?]$/, '')}。`;
        const again = approved ? '，改完要重新定稿' : '';
        problems.add(
          characterId
            ? `${where}提到了没有出场的角色“${name}”${place}请加进出场角色，或改写这一处${again}`
            : candidates.length > 1
              ? `${where}里分不清是${candidates.map((one) => `“${one}”`).join('还是')}${place}请换个写法${again}`
              : `${where}里的“${name}”是几个角色用过的名字，分不清是谁${place}请改用现在的名字${again}`,
        );
      }
      result += text.slice(from, start) + (identity || name);
      from = end;
    }
    return result + text.slice(from);
  });
  return { segment: hidden, replacements: [...replacements.values()], problems: [...problems] };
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
