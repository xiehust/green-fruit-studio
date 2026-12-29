import { groupSegments } from './breakdown.ts';
import {
  type CharacterRef,
  type FormerParagraph,
  type OwnContent,
  type OwnLine,
  type OwnShot,
  type RescriptChange,
  type RescriptDecision,
  RescriptError,
  type RescriptInput,
  type RescriptShot,
  type ShotSource,
  type SourceLine,
} from './rescript.ts';
import {
  type ActionEdit,
  compareScripts,
  editAction,
  moveShots,
  type Part,
  type Planned,
  sortLines,
} from './rescript-plan.ts';
import type { Span } from './script.ts';
import { withoutSpaces } from './script-diff.ts';
import { SHOT_CAST_MAX, SHOT_LINES_MAX, type ShotContent } from './shots.ts';

/** 改好的一句台词。原来就有的沿用编号，所以配音还在。 */
export interface TargetLine extends Omit<OwnLine, 'character'> {
  /** 新加的由写库的人分配。 */
  id: string | null;
  character: CharacterRef;
  /** 在新剧本的哪里。 */
  place: (Span & { paragraph: number }) | null;
}
export interface TargetShot extends Omit<ShotContent, 'cast' | 'lines'> {
  /** 新镜头为 null。 */
  id: string | null;
  /** 新的一段用 new: 开头的临时编号，同一个编号就是同一段。 */
  segmentId: string;
  /** 新加进来的角色还没有选造型，lookId 为 null。 */
  cast: { character: CharacterRef; lookId: string | null }[];
  lines: TargetLine[];
  source: Pick<ShotSource, 'paragraphs' | 'action' | 'former'> | null;
}
export interface TargetScene {
  /** 新的一场为 null。 */
  id: string | null;
  location: string;
  time: string;
  shots: TargetShot[];
}
export interface RescriptTarget {
  title: string;
  scenes: TargetScene[];
  /** 到现在为止，用过的剧本里没有做成镜头的段落。 */
  omitted: string[];
}

/**
 * 按决定算出改好的一集。没有默认、又没有决定的，或者决定不成立的，抛出 RescriptError，一处都不改。
 */
export function applyRescript(
  input: RescriptInput,
  decisions: readonly RescriptDecision[],
): RescriptTarget {
  return new Application(input, decisions).run();
}

interface WorkingScene extends Omit<TargetScene, 'shots'> {
  shots: WorkingShot[];
}
interface WorkingShot extends TargetShot {
  /** 只用来在这里认出它，新镜头也有。 */
  key: string;
}
/** moveShots 靠 id 认。 */
const byKey = (shot: WorkingShot) => ({ id: shot.key, shot });

class Application {
  readonly input: RescriptInput;
  readonly plan: Planned;
  readonly decisions: Map<string, RescriptDecision>;
  readonly shots: Map<string, RescriptShot>;
  title: string;
  scenes: WorkingScene[] = [];
  created = 0;

  constructor(input: RescriptInput, decisions: readonly RescriptDecision[]) {
    this.input = input;
    this.plan = compareScripts(input);
    this.title = input.episode.title;
    this.shots = new Map(
      input.episode.scenes.flatMap(({ shots }) => shots.map((shot) => [shot.id, shot] as const)),
    );
    this.decisions = this.check(decisions);
  }

  private check(decisions: readonly RescriptDecision[]) {
    const known = new Map(this.plan.changes.map((change) => [change.key, change]));
    const made = new Map(decisions.map((one) => [one.key, one]));
    if (made.size !== decisions.length) throw new RescriptError('同一处差异决定了两次');
    if (decisions.some(({ key }) => !known.has(key))) {
      throw new RescriptError('有一处差异已经不在了，请看过最新的对照再决定');
    }
    const open = this.plan.changes.filter(({ key, preset }) => preset === null && !made.has(key));
    if (open.length > 0) throw new RescriptError(`还有 ${open.length} 处没有决定`);
    return new Map(
      this.plan.changes.map((change) => {
        const { key, preset, choices } = change;
        const decision = made.get(key) ?? { key, choice: preset ?? 'keep' };
        if (!choices.includes(decision.choice)) {
          throw new RescriptError('有一处不能这样处理，请看过最新的对照再决定');
        }
        return [key, decision];
      }),
    );
  }

  run(): RescriptTarget {
    this.scenes = this.input.episode.scenes.map(({ id, location, time, shots }) => ({
      id,
      location,
      time,
      shots: shots.map((shot) => this.toTarget(shot)),
    }));
    this.applyTitleAndScenes();
    this.move();
    this.addShots();
    this.removeShots();
    this.separateSegments();
    const { title, scenes } = this;
    return {
      title,
      omitted: this.readOmitted(),
      scenes: scenes.map((scene) => ({
        ...scene,
        shots: scene.shots.map(({ key, ...shot }) => shot),
      })),
    };
  }

  /** 照着改过的不算，例如标题改了地点：以后改回来时还要再问。 */
  private readOmitted(): string[] {
    const { old, omitted } = this.input;
    const followed = new Set(
      this.plan.changes.flatMap((change) =>
        this.choiceOf(change.key) === 'keep' ? [] : change.old,
      ),
    );
    const texts = this.plan.omitted.flatMap((one) =>
      followed.has(one) ? [] : (old.paragraphs[one - 1] ?? []),
    );
    return [...new Set([...omitted, ...texts])];
  }

  private choiceOf = (key: string) => this.decisions.get(key)?.choice ?? 'keep';

  /** 取出自己写的内容，种类要对得上。 */
  private ownOf<K extends string>(
    { key }: RescriptChange,
    field: K,
  ): Extract<OwnContent, Record<K, unknown>>[K] {
    const own = this.decisions.get(key)?.own;
    if (!own || !(field in own)) throw new RescriptError('选了自己写，但是没有写内容');
    return (own as Extract<OwnContent, Record<K, unknown>>)[field];
  }

  private changesOf<K extends RescriptChange['kind']>(
    kind: K,
    shotId?: string,
  ): Extract<RescriptChange, { kind: K }>[] {
    return this.plan.changes.filter(
      (change): change is Extract<RescriptChange, { kind: K }> =>
        change.kind === kind &&
        (shotId === undefined || ('shotId' in change && change.shotId === shotId)),
    );
  }

  private applyTitleAndScenes() {
    for (const change of this.changesOf('title')) {
      const choice = this.choiceOf(change.key);
      if (choice === 'follow') this.title = change.after;
      if (choice === 'own') this.title = this.ownOf(change, 'title');
    }
    for (const change of this.changesOf('scene')) {
      const choice = this.choiceOf(change.key);
      if (choice === 'keep') continue;
      const after = choice === 'own' ? this.ownOf(change, 'scene') : change.after;
      const scene = this.scenes.find((one) => one.id === change.sceneId);
      if (scene) Object.assign(scene, { location: after.location, time: after.time });
    }
  }

  // ---- 已有的镜头 ----

  private toTarget(shot: RescriptShot): WorkingShot {
    const { id, number, version, segmentId, source, cast, lines, ...content } = shot;
    const parts = this.plan.parts.filter((part) => part.shotId === id);
    const places = new Map(
      parts.flatMap(({ next, places: own }) =>
        [...own].map(([lineId, span]) => [lineId, { ...span, paragraph: next ?? 0 }] as const),
      ),
    );
    const target: WorkingShot = {
      ...content,
      key: id,
      id,
      segmentId,
      cast: cast.map(({ characterId, lookId }) => ({ character: { id: characterId }, lookId })),
      lines: this.toLines(shot, parts).map((line) => ({
        ...line,
        place: line.place ?? (line.id === null ? null : (places.get(line.id) ?? null)),
      })),
      source: null,
    };
    this.applyAction(target);
    if (target.lines.length > SHOT_LINES_MAX) {
      throw new RescriptError(
        `镜头 ${number} 会有 ${target.lines.length} 句台词，最多 ${SHOT_LINES_MAX} 句`,
      );
    }
    if (source) {
      const isOurs = source.action !== null && source.action === shot.action;
      const isOwn = this.changesOf('action', id).some(({ key }) => this.choiceOf(key) === 'own');
      target.source = {
        paragraphs: [...new Set(parts.flatMap((part) => part.next ?? []))].sort((a, b) => a - b),
        action: isOurs && !isOwn ? target.action : isOwn ? null : source.action,
        former: parts.flatMap((part) => this.toFormer(part)),
      };
    }
    return target;
  }

  private toLines(shot: RescriptShot, parts: readonly Part[]): TargetLine[] {
    const changes = new Map(
      [...this.changesOf('line', shot.id), ...this.changesOf('line_gone', shot.id)].map(
        (change) => [change.lineId, change],
      ),
    );
    const isReordered = this.changesOf('line_order', shot.id).some(
      ({ key }) => this.choiceOf(key) === 'follow',
    );
    const order = isReordered ? sortLines(shot, parts) : shot.lines.map(({ id }) => id);
    const lines = order.flatMap((lineId): TargetLine[] => {
      const line = shot.lines.find(({ id }) => id === lineId);
      if (!line) return [];
      const { characterId, ...words } = line;
      const kept: TargetLine = { ...words, character: { id: characterId }, place: null };
      const change = changes.get(lineId);
      const choice = change ? this.choiceOf(change.key) : 'keep';
      if (!change || choice === 'keep') return [kept];
      if (choice === 'own') {
        return this.ownOf(change, 'lines').map((own, index) => ({
          ...own,
          id: index === 0 ? lineId : null,
          place: this.find(change.next, own.text),
        }));
      }
      if (change.kind === 'line_gone') return [];
      const { characterId: speaker, ...after } = change.after;
      return [{ ...after, id: lineId, character: { id: speaker }, place: null }];
    });
    for (const change of this.changesOf('line_added', shot.id)) {
      const choice = this.choiceOf(change.key);
      if (choice === 'keep') continue;
      const place = this.plan.addedLines.get(change.key) ?? null;
      const { characterId, ...after } = change.after;
      const added: TargetLine[] =
        choice === 'follow'
          ? [{ ...after, id: null, character: { id: characterId }, place }]
          : this.ownOf(change, 'lines').map((own) => ({
              ...own,
              id: null,
              place: this.find(change.next, own.text) ?? place,
            }));
      // 接在原文里它前面那一句的后面。
      const isBefore = (line: TargetLine) => {
        const own =
          line.place ??
          parts.flatMap((part) => {
            const span = line.id === null ? undefined : part.places.get(line.id);
            return span ? [{ ...span, paragraph: part.next ?? 0 }] : [];
          })[0];
        if (!own || !place) return false;
        return (
          own.paragraph < place.paragraph ||
          (own.paragraph === place.paragraph && own.start < place.start)
        );
      };
      const index = lines.findLastIndex(isBefore) + 1;
      lines.splice(index, 0, ...added);
    }
    return lines;
  }

  /** 自己写的台词，如果原文里有一模一样的字，就记下它在哪里。 */
  private find(numbers: readonly number[], text: string): TargetLine['place'] {
    for (const paragraph of numbers) {
      const start = this.input.next.paragraphs[paragraph - 1]?.indexOf(text) ?? -1;
      if (start !== -1) return { paragraph, start, end: start + text.length };
    }
    return null;
  }

  private applyAction(target: WorkingShot) {
    const changes = this.changesOf('action', target.key);
    const own = changes
      .filter(({ key }) => this.choiceOf(key) === 'own')
      .map((change) => this.ownOf(change, 'action'));
    if (new Set(own).size > 1) throw new RescriptError('同一个镜头的动作写了两种，请写成一样的');
    if (own[0] !== undefined) {
      target.action = own[0];
    } else {
      const edits = changes.flatMap(({ key }): ActionEdit[] =>
        this.choiceOf(key) === 'follow' ? (this.plan.actions.get(key)?.edits ?? []) : [],
      );
      if (edits.length > 0) target.action = editAction(target.action, edits);
    }
    // 换了人说话，他又在画面里，就要出场。
    for (const { character, offscreen } of this.newSpeakers(target)) {
      const isThere = target.cast.some((one) => isSameCharacter(one.character, character));
      if (!offscreen && !isThere) target.cast.push({ character, lookId: null });
    }
    if (target.cast.length > SHOT_CAST_MAX) {
      throw new RescriptError(`一个镜头最多 ${SHOT_CAST_MAX} 个角色`);
    }
  }

  /** 这次新加的，或者换了人说的台词。 */
  private newSpeakers({ key, lines }: WorkingShot) {
    const before = this.shots.get(key)?.lines ?? [];
    return lines.filter((line) => {
      const was = before.find(({ id }) => id === line.id);
      return !was || !isSameCharacter({ id: was.characterId }, line.character);
    });
  }

  /** 镜头还照着旧的原文时，记下那份原文，以后换回来时不再提。有一处照新的改了就不算。 */
  private toFormer({ keys, next, text, lines, isRestored }: Part): FormerParagraph[] {
    const now = next === null ? null : (this.input.next.paragraphs[next - 1] ?? '');
    const isBehind = now === null || withoutSpaces(now) !== withoutSpaces(text);
    const isKept = keys.every((key) => this.choiceOf(key) === 'keep');
    return isBehind && isKept && !isRestored ? [{ paragraph: next, text, lines }] : [];
  }

  // ---- 挪动、新加和删除 ----

  private move() {
    const moves = this.changesOf('moved')
      .filter(({ key }) => this.choiceOf(key) === 'follow')
      .sort((a, b) => (a.next[0] ?? 0) - (b.next[0] ?? 0));
    for (const { sceneId, shotIds, to } of moves) {
      if (to === null) continue;
      if ('afterSceneId' in to) {
        const scene = this.scenes.find((one) => one.id === sceneId);
        if (!scene) continue;
        const rest = this.scenes.filter((one) => one !== scene);
        const index = rest.findIndex((one) => one.id === to.afterSceneId) + 1;
        this.scenes = [...rest.slice(0, index), scene, ...rest.slice(index)];
        continue;
      }
      const moving = this.scenes
        .flatMap((scene) => scene.shots)
        .filter((shot) => shotIds.includes(shot.key));
      // 前面的可能已经挪到别的场去了。
      const target =
        this.scenes.find((scene) => scene.shots.some((shot) => shot.key === to.after)) ??
        this.scenes.find((scene) => scene.id === to.sceneId);
      for (const scene of this.scenes) {
        if (scene !== target) scene.shots = scene.shots.filter((shot) => !moving.includes(shot));
      }
      if (!target) continue;
      const wrapped = new Map(target.shots.concat(moving).map((shot) => [shot, byKey(shot)]));
      const wrap = (shots: WorkingShot[]) => shots.flatMap((shot) => wrapped.get(shot) ?? []);
      target.shots = moveShots(wrap(target.shots), wrap(moving), to.after).map(({ shot }) => shot);
    }
  }

  private addShots() {
    /** 几处都放在同一个地方时，后面的接在前面的后面。 */
    const tails = new Map<string, string>();
    const lastScene = new Map<WorkingScene, WorkingScene>();
    for (const change of this.changesOf('added').sort(
      (a, b) => (a.next[0] ?? 0) - (b.next[0] ?? 0),
    )) {
      if (this.choiceOf(change.key) !== 'own') continue;
      const { place, skipped, groups } = this.ownOf(change, 'shots');
      this.checkCovered(
        change.next,
        skipped,
        groups.flatMap((group) => group.shots),
      );
      // 前面那个镜头可能跟着别的决定挪到了另一场，新镜头跟着它走。
      const home = this.scenes.find((scene) =>
        place?.after
          ? scene.shots.some((shot) => shot.key === place.after)
          : scene.id === place?.sceneId,
      );
      if (!home && (place || groups.some(({ scene }) => scene === null)))
        throw new RescriptError('要放新镜头的地方已经不在了，请重新选择');
      for (const { scene, shots } of groups) {
        const added = this.toNewShots(shots);
        if (scene === null && home && place) {
          const spot = `${place.sceneId}:${place.after}`;
          const after = tails.get(spot) ?? place.after;
          const index = after === null ? 0 : home.shots.findIndex((shot) => shot.key === after) + 1;
          home.shots.splice(index, 0, ...added);
          const last = added.at(-1);
          if (last) tails.set(spot, last.key);
          continue;
        }
        if (scene === null) continue;
        const created: WorkingScene = { id: null, ...scene, shots: added };
        const before = home ? (lastScene.get(home) ?? home) : this.scenes.at(-1);
        this.scenes.splice(before ? this.scenes.indexOf(before) + 1 : 0, 0, created);
        if (home) lastScene.set(home, created);
      }
    }
  }

  private checkCovered(numbers: readonly number[], skipped: number[], shots: readonly OwnShot[]) {
    const used = new Set([...skipped, ...shots.flatMap((shot) => shot.paragraphs)]);
    const left = numbers.filter((one) => !used.has(one));
    if (left.length > 0) {
      throw new RescriptError(`新剧本的第 ${left.join('、')} 段还没有放进镜头，也没有标成不用拍`);
    }
    if ([...used].some((one) => !numbers.includes(one))) {
      throw new RescriptError('新镜头写的段落不在这一处');
    }
    const empty = shots.some((shot) => shot.action === '' && shot.lines.length === 0);
    if (empty) throw new RescriptError('有一个新镜头是空的，请写上动作或台词');
  }

  private toNewShots(shots: readonly OwnShot[]): WorkingShot[] {
    const prefix = `new:${this.created}`;
    this.created += 1;
    const groups = groupSegments(shots, this.input.limits).flatMap((group, at) =>
      group.map(() => at),
    );
    return shots.map((shot, index): WorkingShot => {
      const { cast, lines, paragraphs, isRewritten, ...content } = shot;
      return {
        ...content,
        cameraPosition: '',
        lens: '',
        composition: '',
        eyeline: '',
        focus: '',
        key: `${prefix}:${index}`,
        id: null,
        segmentId: `${prefix}:${groups[index]}`,
        cast: cast.map((character) => ({ character, lookId: null })),
        lines: lines.map((line) => ({
          ...line,
          id: null,
          place: this.find(paragraphs, line.text),
        })),
        source: {
          paragraphs: [...new Set(paragraphs)].sort((a, b) => a - b),
          action: isRewritten ? null : shot.action,
          former: [],
        },
      };
    });
  }

  private removeShots() {
    const gone = new Set(
      this.changesOf('shot_gone').flatMap(({ key, shotId }) =>
        this.choiceOf(key) === 'follow' ? shotId : [],
      ),
    );
    for (const scene of this.scenes) {
      scene.shots = scene.shots.filter((shot) => !gone.has(shot.key));
    }
  }

  /** 合成一段的镜头必须前后相连。被隔开的，前面的留在原来那一段，后面的单独成一段。 */
  private separateSegments() {
    const used = new Set<string>();
    for (const scene of this.scenes) {
      let from = '';
      let to = '';
      for (const shot of scene.shots) {
        if (shot.segmentId !== from) {
          from = shot.segmentId;
          to = used.has(from) ? `new:split:${shot.key}` : from;
          used.add(from);
        }
        shot.segmentId = to;
      }
    }
  }
}

const isSameCharacter = (a: CharacterRef, b: CharacterRef) =>
  'id' in a ? 'id' in b && a.id === b.id : 'name' in b && a.name === b.name;

/** 写库用：每句台词在新剧本的哪里。 */
export const sourceLinesOf = (lines: readonly (TargetLine & { id: string })[]): SourceLine[] =>
  lines.flatMap(({ id, place }) => (place ? [{ lineId: id, ...place }] : []));
