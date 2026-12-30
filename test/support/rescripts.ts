import {
  AUTO_LINE,
  type BreakdownContent,
  type EpisodeText,
  type KnownSettings,
  lineText,
  type OwnShots,
  planRescript,
  type RescriptChange,
  type RescriptDecision,
  type RescriptEpisode,
  type RescriptInput,
  type RescriptTarget,
  readSource,
  sceneTimeOf,
  sourceLinesOf,
} from '@green-fruit/shared';
import { breakDown, LIMITS } from './breakdowns.ts';
import type { Random } from './random.ts';

let count = 0;
/** 像 uuid 一样的编号，每次运行都相同，出错时才好重现。 */
const uuid = () => {
  count += 1;
  return `00000000-0000-4000-8000-${String(count).padStart(12, '0')}`;
};

/** 用模拟的模型拆好、确认成的一集，和写库之后的一样。 */
export async function confirmedEpisode(paragraphs: string[]) {
  const { source, content } = await breakDown(paragraphs);
  const people = new Map(content.characters.map(({ id }) => [id, uuid()]));
  // 不知道谁说的，确认之前都要填，这里随便填一个。
  const somebody = uuid();
  const known: KnownSettings = {
    characters: [
      ...content.characters.map(({ id, name, aliases }) => ({
        id: people.get(id) ?? '',
        name,
        aliases: aliases.map((alias) => alias.name),
        disabled: false,
        looks: [{ id: uuid(), name: '默认造型', disabled: false }],
      })),
      { id: somebody, name: '无名氏', aliases: [], disabled: false, looks: [] },
    ],
    locations: content.scenes.map(({ location }) => ({
      id: uuid(),
      name: location || '某处',
      disabled: false,
    })),
  };
  let number = 0;
  const episode: RescriptEpisode = {
    title: content.title,
    version: 1,
    scenes: content.scenes.map((scene) => ({
      id: uuid(),
      locationId: uuid(),
      location: scene.location || '某处',
      time: sceneTimeOf(scene),
      version: 1,
      shots: scene.shots.map((shot) => {
        number += 1;
        const lines = shot.lines.map((line) => ({ line, id: uuid() }));
        return {
          id: uuid(),
          number,
          segmentId: uuid(),
          version: 1,
          durationMs: shot.durationMs,
          size: shot.size,
          cameraMove: shot.cameraMove,
          action: shot.action,
          cameraPosition: '',
          lens: '',
          composition: '',
          eyeline: '',
          focus: '',
          cast: shot.cast.map((id) => ({
            characterId: people.get(id) ?? '',
            lookId: known.characters.find((one) => one.id === people.get(id))?.looks[0]?.id ?? '',
          })),
          lines: lines.map(({ line, id }) => ({
            id,
            characterId: people.get(line.characterId ?? '') ?? somebody,
            text: lineText(source, line),
            tone: line.tone,
            offscreen: line.offscreen,
            pauseMs: 300,
            delivery: AUTO_LINE,
          })),
          source: {
            paragraphs: shot.paragraphs,
            lines: lines.map(({ line: { paragraph, start, end }, id }) => ({
              lineId: id,
              paragraph,
              start,
              end,
            })),
            action: shot.isRewritten ? null : shot.action,
            former: [],
          },
        };
      }),
    })),
  };
  return { episode, known, content };
}

export const inputOf = (
  {
    episode,
    known,
  }: { episode: RescriptEpisode; known: KnownSettings; content?: BreakdownContent },
  old: EpisodeText | string[],
  next: EpisodeText | string[],
  omitted: string[] = [],
): RescriptInput => ({
  old: Array.isArray(old) ? { title: '', paragraphs: old } : old,
  next: Array.isArray(next) ? { title: '', paragraphs: next } : next,
  episode,
  known,
  written: [],
  omitted,
  limits: LIMITS,
});

/** 写进数据库再读出来的样子。 */
export function toEpisode(
  target: RescriptTarget,
  known: KnownSettings,
): { episode: RescriptEpisode; known: KnownSettings } {
  const characters = [...known.characters];
  const idOf = (character: { id: string } | { name: string }) => {
    if ('id' in character) return character.id;
    const found = characters.find(({ name }) => name === character.name);
    if (found) return found.id;
    const id = uuid();
    characters.push({ id, name: character.name, aliases: [], disabled: false, looks: [] });
    return id;
  };
  const episode: RescriptEpisode = {
    title: target.title,
    version: 1,
    scenes: target.scenes.map((scene) => ({
      ...scene,
      id: scene.id ?? uuid(),
      locationId: uuid(),
      version: 1,
      shots: scene.shots.map(({ cast, lines: own, source, ...shot }) => {
        const lines = own.map((line) => ({ ...line, id: line.id ?? uuid() }));
        return {
          ...shot,
          id: shot.id ?? uuid(),
          number: 0,
          version: 1,
          cast: cast.map(({ character, lookId }) => ({
            characterId: idOf(character),
            lookId: lookId ?? uuid(),
          })),
          lines: lines.map(({ character, place, ...line }) => ({
            pauseMs: 300,
            delivery: AUTO_LINE,
            ...line,
            characterId: idOf(character),
          })),
          source: source && { ...source, lines: sourceLinesOf(lines) },
        };
      }),
    })),
  };
  return { episode, known: { ...known, characters } };
}

/** 每一处都照这个办法处理，做不到就保持原样。 */
export const decideAll = (
  input: RescriptInput,
  choose: (change: RescriptChange) => RescriptDecision['choice'],
): RescriptDecision[] =>
  planRescript(input).changes.map((change) => {
    const wanted = choose(change);
    const choice = change.choices.includes(wanted) ? wanted : 'keep';
    return { key: change.key, choice, ...(choice === 'own' ? { own: ownOf(input, change) } : {}) };
  });

/** 像主人看过建议之后原样用它。 */
function ownOf({ known }: RescriptInput, change: RescriptChange): RescriptDecision['own'] {
  const [somebody] = known.characters;
  const toCharacter = (id: string) => ({ id: id || (somebody?.id ?? '') });
  switch (change.kind) {
    case 'title':
      return { title: change.after };
    case 'scene':
      return { scene: change.after };
    case 'line':
    case 'line_added': {
      const { characterId, ...line } = change.after;
      return { lines: [{ ...line, character: toCharacter(characterId) }] };
    }
    case 'line_gone':
      return { lines: [] };
    case 'action':
      return { action: change.after ?? `${change.before}（改过）` };
    case 'added':
      return { shots: coverAll(change.draft) };
    default:
      return undefined;
  }
}

/** 新的一场认不出地点时随便填一个。 */
const coverAll = (draft: OwnShots): OwnShots => ({
  ...draft,
  groups: draft.groups.map(({ scene, shots }) => ({
    scene: scene && { ...scene, location: scene.location || '某处' },
    shots,
  })),
});

/** 随便改几处：改字、加、删、挪动、合并和换掉整段。 */
export function mutate(random: Random, paragraphs: readonly string[], more: readonly string[]) {
  const { int, pick, chance } = random;
  const next = [...paragraphs];
  const times = 1 + int(5);
  for (let time = 0; time < times; time += 1) {
    const at = int(next.length + 1);
    const text = next[at] ?? '';
    switch (int(7)) {
      case 0:
        next.splice(at, 0, pick(more));
        break;
      case 1:
        if (next.length > 1) next.splice(at, 1);
        break;
      case 2: {
        const length = 1 + int(4);
        const block = next.splice(int(next.length), length);
        next.splice(int(next.length + 1), 0, ...block);
        break;
      }
      case 3:
        if (text) next[at] = pick(more);
        break;
      case 4:
        if (text) next[at] = `${chance(0.5) ? '　' : ''}${text}${chance(0.5) ? ' ' : ''}`;
        break;
      default: {
        const characters = [...text];
        const from = int(characters.length + 1);
        characters.splice(
          from,
          int(4),
          ...pick(['', '雨', '快走', '“好。”', '（笑）', '。', '老周：']),
        );
        const words = characters.join('');
        if (text && words.trim()) next[at] = words;
      }
    }
  }
  return next;
}

export { readSource };
