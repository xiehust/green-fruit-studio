import {
  applyOperations,
  type Breakdown,
  type BreakdownContent,
  type BreakdownOperation,
  breakdownChangesSchema,
  OperationError,
  readSource,
  type ScriptSource,
} from '@green-fruit/shared';
import { ApiFailure, api } from '../api.ts';
import { canRedo, describeStep } from './lost.ts';
import { isOwnSave, rememberSave } from './own-saves.ts';
import { share } from './share.ts';

/**
 * 修改一份拆分稿。每一步马上显示，再依次发给服务器，服务器用同样的规则再算一遍。
 * 不依赖 React，测试直接用它连真的接口；页面用 useBreakdown 接上。
 */

/** 已经显示出来、还没有存好的一步。 */
type Step = EditStep | RevertStep;
interface EditStep {
  kind: 'edit';
  /** 重试时不变，靠它认出是不是自己存的。 */
  saveId: string;
  operations: BreakdownOperation[];
  /** 做这一步之前的内容。 */
  before: BreakdownContent;
}
/** 退回到以前的一版。撤销和重做只换位置；从历史里选的算新的一步。 */
interface RevertStep {
  kind: 'revert';
  saveId: string;
  to: number;
  move: 'undo' | 'redo' | null;
  /** 手上有那一版的内容，已经显示出来了，不用等服务器。 */
  isShown: boolean;
}

/** 确定没有存上的几步。内容都写出来，由主人自己决定要不要再改一次。 */
export interface Lost {
  text: string;
  /** 每一步写了什么。 */
  steps: string[];
  /** 只有一步、又不会改错东西时，可以照样再做一次。 */
  redo: Pick<EditStep, 'operations' | 'before'> | null;
}

export interface EditingState {
  /** 服务器上最新的一版。 */
  saved: Breakdown;
  /** 现在显示的内容，已经包括还没存好的几步。 */
  content: BreakdownContent;
  queue: Step[];
  /** 没存上、可以用同一个编号重新发的原因。它还在时不能接着改。 */
  unsent: string | null;
  /** 主人处理之前一直留着，新的修改不会把它清掉。 */
  lost: Lost | null;
  /** 刚才那一下为什么没有做。下一次做成时清掉。 */
  problem: string | null;
  /** 可以撤销和重做的各版，以及现在在哪一版。 */
  timeline: number[];
  position: number;
  /** 读不到了，页面要重新读取。 */
  gone: boolean;
}

/** 能撤销的只有最后连着的、在这里做的几步。再往前是别处做的，撤掉就把别人的改动撤了。 */
function start(saved: Breakdown) {
  const madeBy = new Map(saved.history.map(({ version, saveId }) => [version, saveId]));
  let base = saved.version;
  while (base > 1 && isOwnSave(madeBy.get(base) ?? '')) base -= 1;
  return {
    saved,
    content: saved.content,
    queue: [] as Step[],
    unsent: null,
    timeline: Array.from({ length: saved.version - base + 1 }, (_, index) => base + index),
    position: saved.version - base,
  };
}

type Timeline = Pick<EditingState, 'timeline' | 'position'>;
/** 这一步存成第 version 版之后，撤销和重做的位置。 */
function advance({ timeline, position }: Timeline, step: Step, version: number): Timeline {
  if (step.kind === 'revert' && step.move) {
    return { timeline, position: position + (step.move === 'undo' ? -1 : 1) };
  }
  return { timeline: [...timeline.slice(0, position + 1), version], position: position + 1 };
}
/** 手上的几步都存好之后的位置。每一步正好是新的一版，所以不用等。 */
const ahead = ({ saved, queue, timeline, position }: EditingState): Timeline =>
  queue.reduce<Timeline>((at, step, index) => advance(at, step, saved.version + index + 1), {
    timeline,
    position,
  });

const MOVES = { undo: '撤销', redo: '重做' };
const BLOCKED = '刚才点的没有做：前面的修改还没有存上，请先点“再保存一次”';
const NOT_OWN =
  '没有撤销：再往前的修改不是在这个页面里做的，不能从这里撤掉。要退回以前的样子，请点“以前的版本”选一版';
const WAIT = '刚才点的没有做：正在撤销或退回，请等一下再试';

export class BreakdownEditing {
  readonly source: ScriptSource;
  #state: EditingState;
  /** 这次打开之后见过的各版内容，撤销和重做时马上显示。 */
  #contents: Map<number, BreakdownContent>;
  #sending: Promise<void> | null = null;
  readonly #listeners = new Set<() => void>();

  constructor(loaded: Breakdown) {
    this.source = readSource(loaded.paragraphs);
    this.#contents = new Map([[loaded.version, loaded.content]]);
    this.#state = { ...start(loaded), lost: null, problem: null, gone: false };
  }

  readonly getState = () => this.#state;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  #update(change: Partial<EditingState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** 现在不能改的原因。 */
  get #obstacle(): string | null {
    if (this.#state.saved.confirmed) return '这份拆分稿已经确认，不能再改';
    if (this.#state.unsent) return BLOCKED;
    return this.isReverting ? WAIT : null;
  }
  /** 正在退回到一版还没见过的，等看到它的内容才能接着改。 */
  get isReverting() {
    return this.#state.queue.some((step) => step.kind === 'revert' && !step.isShown);
  }
  /** 显示的内容、排队的步骤和它将来的版本号一起变。 */
  #enqueue(step: Step, next: BreakdownContent | undefined) {
    rememberSave(step.saveId);
    const { content, queue, saved } = this.#state;
    const shown = next ? share(content, next) : content;
    if (next) this.#contents.set(saved.version + queue.length + 1, shown);
    this.#update({ content: shown, queue: [...queue, step], problem: null });
    return this.#send();
  }
  get canUndo() {
    return ahead(this.#state).position > 0;
  }
  /** 前面还有修改，但不是在这里做的。这时按撤销只说明原因。 */
  get isUndoBlocked() {
    return !this.canUndo && (this.#state.timeline[0] ?? 1) > 1;
  }
  get canRedo() {
    const { timeline, position } = ahead(this.#state);
    return position < timeline.length - 1;
  }

  /** 做一步。做不了时返回原因，页面上什么都不变，由调用的地方显示。 */
  readonly tryRun = (operations: BreakdownOperation[]): string | null => {
    if (this.#obstacle) return this.#obstacle;
    const { content } = this.#state;
    // 先按服务器的规则检查，太长的在这里就说清楚，不用等存的时候才发现。
    const allowed = breakdownChangesSchema.shape.operations.safeParse(operations);
    if (!allowed.success) return allowed.error.issues[0]?.message ?? '填写的内容不正确';
    let next: BreakdownContent;
    try {
      next = applyOperations(this.source, content, operations);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      return error.message;
    }
    const saveId = crypto.randomUUID();
    void this.#enqueue({ kind: 'edit', saveId, operations, before: content }, next);
    return null;
  };

  /** 做一步，做不了时在页面上写明原因，返回 false。 */
  readonly run = (operations: BreakdownOperation[]): boolean => {
    const problem = this.tryRun(operations);
    if (problem) this.#update({ problem });
    return problem === null;
  };

  /** 退回到某一版，之后还能再退回来。 */
  readonly revert = (to: number) => this.#revert(to, null);
  /** 不用等前面的存好，连着按几次就撤销几步。 */
  readonly undo = async () => {
    if (this.isUndoBlocked) return this.#update({ problem: NOT_OWN });
    const { timeline, position } = ahead(this.#state);
    await this.#revert(timeline[position - 1], 'undo');
  };
  readonly redo = () => {
    const { timeline, position } = ahead(this.#state);
    return this.#revert(timeline[position + 1], 'redo');
  };
  async #revert(to: number | undefined, move: 'undo' | 'redo' | null) {
    if (to === undefined) return;
    const obstacle = this.#obstacle;
    // 正在撤销时接着按，排在后面。
    if (obstacle && !(obstacle === WAIT && move)) {
      this.#update({ problem: obstacle });
      return;
    }
    const known = this.#contents.get(to);
    const saveId = crypto.randomUUID();
    await this.#enqueue({ kind: 'revert', saveId, to, move, isShown: known !== undefined }, known);
  }

  /** 没有正在存、也没有存不上的，可以直接换成别处改好的一版。 */
  get isSettled() {
    return this.#state.queue.length === 0 && this.#state.unsent === null;
  }
  /** 别处改过或确认了：换成最新的。写到一半的表单只记着改过的字段，不受影响。之前做的就不能再撤销了。 */
  readonly adopt = (latest: Breakdown) => {
    const { saved, content } = this.#state;
    const isNewer =
      latest.version > saved.version ||
      (latest.version === saved.version && latest.confirmed !== null && !saved.confirmed);
    if (!this.isSettled || !isNewer) return;
    this.#contents = new Map([[latest.version, latest.content]]);
    this.#update({ ...start(latest), content: share(content, latest.content) });
  };

  /** 用同一个编号重新发，已经存好的不会再做一遍。存上了返回 true。 */
  readonly resend = async (): Promise<boolean> => {
    this.#update({ unsent: null, problem: null });
    await this.#send();
    return this.#state.unsent === null;
  };
  /** 在最新的上面照样再做一次。做不了时提示留着。 */
  readonly redoLost = () => {
    const { lost, content } = this.#state;
    if (!lost?.redo) return;
    const { before, operations } = lost.redo;
    // 看到提示之后可能又改过，所以现在再核对一遍。
    if (!canRedo(this.source, before, content, operations)) {
      const problem = '后面又改过，不能照样再做一次。请照着上面写的自己改';
      this.#update({ lost: { ...lost, redo: null }, problem });
    } else if (this.run(operations)) this.#update({ lost: null });
  };
  readonly dismissLost = () => this.#update({ lost: null });
  readonly dismissProblem = () => this.#update({ problem: null });

  /** 等手上的几步都存好。还有没存上的，或者没看过的提示时，返回 null。 */
  readonly settle = async (): Promise<Breakdown | null> => {
    await this.#sending;
    const { queue, saved, lost } = this.#state;
    return queue.length === 0 && !lost ? saved : null;
  };

  #send(): Promise<void> {
    this.#sending ??= this.#sendAll().finally(() => {
      this.#sending = null;
    });
    return this.#sending;
  }
  async #sendAll() {
    while (true) {
      const { saved, queue, unsent } = this.#state;
      const [step] = queue;
      if (!step || unsent) return;
      const { version, id } = saved;
      const { saveId } = step;
      try {
        const next =
          step.kind === 'edit'
            ? await api<Breakdown>('PATCH', `/api/breakdowns/${id}`, {
                body: { version, saveId, operations: step.operations },
              })
            : await api<Breakdown>('POST', `/api/breakdowns/${id}/revert`, {
                body: { version, saveId, to: step.to },
              });
        this.#accept(step, next);
      } catch (error) {
        if (!(error instanceof ApiFailure)) throw error;
        await this.#explain(step, error);
      }
    }
  }

  /** 最前面的一步存好了。 */
  #accept(step: Step, saved: Breakdown) {
    const { content, queue, timeline, position } = this.#state;
    const rest = queue.slice(1);
    // 后面还有没存的，显示的已经比这一版新。
    const shown = rest.length > 0 ? content : share(content, saved.content);
    if (rest.length === 0) this.#contents.set(saved.version, shown);
    this.#update({
      saved,
      queue: rest,
      content: shown,
      ...advance({ timeline, position }, step, saved.version),
    });
  }

  /** 这一步没有收到“存好了”。先查清楚到底存了没有，再决定怎么说。 */
  async #explain(step: Step, error: ApiFailure) {
    if (error.code === 'version_conflict' && error.latest) {
      return this.#compare(step, error.latest as Breakdown, error);
    }
    if (error.code === 'invalid_input') {
      return this.#lose(this.#state.saved, `没有存上：${error.message}`, this.#state.queue);
    }
    if (error.code === 'not_found') return this.#update({ gone: true });
    // 登录过期、服务器太忙之类的，确定没有存，内容留着，处理好之后再存一次。
    if (!error.uncertain && error.code !== 'already_confirmed') {
      return this.#update({ unsent: `修改还没有存上：${error.message}` });
    }
    let latest: Breakdown;
    try {
      latest = await api<Breakdown>('GET', `/api/breakdowns/${this.#state.saved.id}`);
    } catch (failure) {
      if (!(failure instanceof ApiFailure)) throw failure;
      return this.#update({
        unsent: `不确定刚才的修改有没有存上：${failure.message}。再保存一次不会重复`,
      });
    }
    return this.#compare(step, latest, error);
  }

  /** 和服务器上最新的一版核对。历史里有这一次的编号，就是已经存好了，不管后面别处又改过几次。 */
  #compare(step: Step, latest: Breakdown, error: ApiFailure) {
    const { saved, queue } = this.#state;
    const mine = latest.history.find((one) => one.saveId === step.saveId);
    if (mine && mine.version === latest.version) return this.#accept(step, latest);
    if (mine) {
      const rest = queue.slice(1);
      return this.#lose(latest, '刚才的修改已经存上了，之后又在别处改过', rest, step);
    }
    if (latest.version === saved.version && !latest.confirmed) {
      return this.#update({ unsent: `刚才的修改还没有存上：${error.message}` });
    }
    const why = latest.confirmed
      ? '这份拆分稿已经在别处确认过，不能再改'
      : '这份拆分稿刚在别处改过';
    return this.#lose(latest, why, queue);
  }

  /** 改用服务器上的一版，把没有存上的几步写出来。 */
  #lose(latest: Breakdown, why: string, steps: readonly Step[], savedStep?: Step) {
    const { content, lost: before } = this.#state;
    const [only] = steps;
    const canAgain =
      steps.length === 1 &&
      only?.kind === 'edit' &&
      !before &&
      !savedStep &&
      !latest.confirmed &&
      canRedo(this.source, only.before, latest.content, only.operations);
    const own = steps.flatMap((step) =>
      step.kind === 'edit'
        ? describeStep(this.source, step.before, step.operations)
        : [step.move ? MOVES[step.move] : `退回到第 ${step.to} 版`],
    );
    this.#contents = new Map([[latest.version, latest.content]]);
    this.#update({
      ...start(latest),
      content: share(content, latest.content),
      problem: null,
      lost: {
        text: `${why}。${own.length > 0 ? '下面的修改没有存上，' : ''}现在显示的是最新的内容`,
        // 上一次的提示还没有看，接在后面。
        steps: [...(before?.steps ?? []), ...own],
        redo: canAgain ? only : null,
      },
    });
  }
}
