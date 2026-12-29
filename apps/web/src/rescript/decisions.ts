import {
  type ActionChange,
  type ActionPart,
  type CharacterRef,
  combineActions,
  type OwnContent,
  type OwnLine,
  type OwnShots,
  type Rescript,
  type RescriptChange,
  type RescriptChoice,
  type RescriptDecision,
} from '@green-fruit/shared';
import { useCallback, useMemo, useState } from 'react';
import { isPlainEdit } from './words.ts';

/** 自己写的内容，先留在页面上。换成别的选择时也不丢，换回来接着写。 */
export interface OwnDraft {
  title?: string;
  scene?: { location: string; time: string };
  lines?: OwnLine[];
  shots?: OwnShots;
}
interface Made {
  choice: RescriptChoice;
  /** 决定时这一处的样子。之后在别处变过，就要重新看。 */
  seen: string;
}

/** 建议放在哪里会跟着别的镜头变，不影响已经写的内容，所以不算变过。要删掉的镜头，里面写着什么也要看。 */
const seenOf = (change: RescriptChange, shots: Rescript['shots']) => {
  if (change.kind === 'added') return JSON.stringify({ ...change, draft: null, place: null });
  if (change.kind !== 'shot_gone') return JSON.stringify(change);
  return JSON.stringify([change, shots.find((shot) => shot.id === change.shotId)]);
};

/**
 * 每一处的决定。同一个镜头的几处动作共用一份自己写的内容，因为动作是整个写的。确认之前都只在页面上，
 * 什么都不会存。
 */
export function useDecisions({ plan, shots }: Rescript) {
  const [made, setMade] = useState<Record<string, Made>>({});
  const [own, setOwn] = useState<Record<string, OwnDraft>>({});
  const [actions, setActions] = useState<Record<string, string>>({});

  const changes = useMemo(() => new Map(plan.changes.map((one) => [one.key, one])), [plan]);
  /** 决定之后又在别处变过的，要重新决定，不能退回到默认的办法。 */
  const isStale = useCallback(
    (change: RescriptChange) => {
      const decision = made[change.key];
      return decision !== undefined && decision.seen !== seenOf(change, shots);
    },
    [made, shots],
  );
  /** 上面这些，加上已经没有了的。主人说过知道了的不算。 */
  const stale = useMemo(
    () =>
      Object.entries(made).filter(([key, { seen }]) => {
        const change = changes.get(key);
        return seen !== '' && (!change || isStale(change));
      }).length,
    [made, changes, isStale],
  );
  const choiceOf = useCallback(
    (change: RescriptChange): RescriptChoice | null =>
      isStale(change) ? null : (made[change.key]?.choice ?? change.preset),
    [made, isStale],
  );
  const chooseAll = useCallback(
    (all: readonly RescriptChange[], choice: RescriptChoice) => {
      setMade((now) => ({
        ...now,
        ...Object.fromEntries(all.map((one) => [one.key, { choice, seen: seenOf(one, shots) }])),
      }));
    },
    [shots],
  );
  const choose = useCallback(
    (change: RescriptChange, choice: RescriptChoice) => chooseAll([change], choice),
    [chooseAll],
  );
  const write = useCallback((change: RescriptChange, draft: OwnDraft) => {
    setOwn((now) => ({ ...now, [change.key]: { ...now[change.key], ...draft } }));
  }, []);
  const writeAction = useCallback((shotId: string, text: string) => {
    setActions((now) => ({ ...now, [shotId]: text }));
  }, []);
  /** 主人知道了。变过的仍然要重新决定，写过的内容留着。 */
  const dropStale = useCallback(() => {
    setMade((now) =>
      Object.fromEntries(
        Object.entries(now).flatMap(([key, decision]) => {
          const change = changes.get(key);
          if (!change) return [];
          return [[key, isStale(change) ? { ...decision, seen: '' } : decision]];
        }),
      ),
    );
  }, [changes, isStale]);

  const open = plan.changes.filter((change) => choiceOf(change) === null);
  const plain = open.filter(isPlainEdit);

  /** 要提交的。写得不完整时返回是哪一处、为什么。 */
  function collect(): { decisions: RescriptDecision[] } | { change: RescriptChange; why: string } {
    const decisions: RescriptDecision[] = [];
    for (const change of plan.changes) {
      const choice = choiceOf(change);
      if (choice === null) return { change, why: '这一处还没有决定' };
      if (choice !== 'own') {
        decisions.push({ key: change.key, choice });
        continue;
      }
      const written = toOwn(change, own[change.key] ?? {}, actions);
      if (typeof written === 'string') return { change, why: written };
      decisions.push({ key: change.key, choice, own: written });
      if (change.kind === 'action' && combinedOf(change.shotId) === null) {
        return { change, why: '这个镜头有几处动作改到了同一个地方，请写在一起' };
      }
    }
    return { decisions };
  }

  /**
   * 一个镜头有几处动作要改、其中有自己写的时，合起来是什么样。合不起来为 null，不用合为 undefined。
   */
  function combinedOf(shotId: string): string | null | undefined {
    const all = plan.changes.filter((one) => one.kind === 'action' && one.shotId === shotId);
    const parts = all.flatMap((change): ActionPart[] => {
      if (change.kind !== 'action') return [];
      const choice = choiceOf(change);
      if (choice === 'own') return [{ own: actionOf(change, actions) }];
      return choice === 'follow' ? [{ edits: change.edits ?? [] }] : [];
    });
    const [first] = all;
    if (first?.kind !== 'action' || parts.length < 2 || !parts.some((part) => 'own' in part)) {
      return undefined;
    }
    return combineActions(first.before, parts);
  }

  return {
    ...{ choiceOf, isStale, choose, chooseAll, write, writeAction, dropStale, collect, combinedOf },
    ...{ own, actions, open, plain, stale },
    /** 有没有决定过什么，离开前要不要问。 */
    isDirty: Object.keys(made).length > 0,
  };
}
export type Decisions = ReturnType<typeof useDecisions>;

/** 主人自己写过、换掉就没有了的。照着建议的或者模型拆的、没有动过的不算。 */
export const hasWritten = (
  shots: OwnShots | undefined,
  given: readonly (OwnShots | undefined)[],
): boolean =>
  shots !== undefined && !given.some((one) => JSON.stringify(one) === JSON.stringify(shots));

/** 打开“我自己来”时先填好的内容。 */
export const linesOf = (change: RescriptChange, draft: OwnDraft | undefined): OwnLine[] => {
  if (draft?.lines) return draft.lines;
  if (change.kind === 'line_gone') return [toLine(change.before)];
  if (change.kind === 'line' || change.kind === 'line_added') return [toLine(change.after)];
  return [];
};
const toLine = ({
  characterId,
  ...line
}: Omit<OwnLine, 'character'> & { characterId: string }): OwnLine => ({
  ...line,
  character: characterId ? { id: characterId } : NOBODY,
});
/** 还没有选是谁。 */
export const NOBODY: CharacterRef = { name: '' };
const isNobody = (ref: CharacterRef) => 'name' in ref && ref.name.trim() === '';

function toOwn(
  change: RescriptChange,
  draft: OwnDraft,
  actions: Readonly<Record<string, string>>,
): OwnContent | string {
  switch (change.kind) {
    case 'title':
      return { title: draft.title ?? change.after };
    case 'scene': {
      const scene = draft.scene ?? change.after;
      return scene.location.trim() ? { scene } : '请填写地点';
    }
    case 'line':
    case 'line_gone':
    case 'line_added': {
      const lines = linesOf(change, draft);
      return checkLines(lines) || { lines };
    }
    case 'action':
      return { action: actionOf(change, actions) };
    case 'added': {
      const shots = draft.shots ?? change.draft;
      return checkShots(change.next, shots) || { shots: tidy(shots, change.joins.length > 0) };
    }
    default:
      return '这一处不能自己写';
  }
}

/** 自己写的动作。没有动过时是建议的，或者现在的。 */
export const actionOf = (change: ActionChange, actions: Readonly<Record<string, string>>): string =>
  actions[change.shotId] ?? change.after ?? change.before;

function checkLines(lines: readonly OwnLine[]): string {
  if (lines.some(({ character }) => isNobody(character))) return '有一句台词还没有选是谁说的';
  return lines.some(({ text }) => text.trim() === '') ? '有一句台词是空的，请写上或者去掉' : '';
}
/** 还差什么。都写好时为空。 */
export function checkShots(paragraphs: readonly number[], { groups, skipped }: OwnShots): string {
  const shots = groups.flatMap((group) => group.shots);
  const used = new Set([...skipped, ...shots.flatMap((shot) => shot.paragraphs)]);
  const left = paragraphs.filter((one) => !used.has(one));
  if (left.length > 0) return `第 ${left.join('、')} 段还没有放进镜头，也没有标成不用拍`;
  if (groups.some(({ scene }) => scene && !scene.location.trim())) return '请填写新的一场在哪里';
  if (shots.some(({ action, lines }) => !action.trim() && lines.length === 0)) {
    return '有一个新镜头是空的，请写上动作或台词';
  }
  if (shots.some(({ durationMs }) => !Number.isInteger(durationMs / 100) || durationMs < 100)) {
    return '时长请填写秒数，最多一位小数，例如 4 或 4.5';
  }
  return checkLines(shots.flatMap((shot) => shot.lines));
}
/** 最后一场要接后面已有的镜头时，没有新镜头也留着。 */
export const withoutEmpty = (groups: OwnShots['groups'], isJoined: boolean) =>
  groups.filter(
    (group, index) =>
      group.shots.length > 0 || (isJoined && group.scene !== null && index === groups.length - 1),
  );
/** 去掉空的场，和没有写称呼的人。 */
const tidy = (shots: OwnShots, isJoined: boolean): OwnShots => ({
  ...shots,
  groups: withoutEmpty(shots.groups, isJoined).map((group) => ({
    ...group,
    shots: group.shots.map((shot) => ({
      ...shot,
      cast: shot.cast.filter((one) => !isNobody(one)),
    })),
  })),
});
