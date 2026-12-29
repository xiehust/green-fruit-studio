import { useState } from 'react';
import { ApiFailure } from './api.ts';
import { useUnsaved } from './unsaved.tsx';

/** 会被人修改的内容。 */
export interface Versioned {
  version: number;
  /** 产生当前版本的那次保存的编号，由发起保存的界面生成。 */
  saveId: string;
}

/** 发出去但还不知道结果的一次保存。 */
interface Attempt<F> {
  saveId: string;
  /** 提交时表单里的样子。 */
  form: F;
  changes: object;
}

/** 不知道结果的那几次保存，后来弄清的结果。 */
export interface Outcome {
  /** 生效的那一次提交的字段，都没有生效时为 null，分不清时为 undefined。 */
  applied: object | null | undefined;
  /** 现在的内容是别人改过的，不能说成是自己原来的。 */
  byOthers: boolean;
}

export interface VersionedFormOptions<T extends Versioned, F extends object> {
  /** 读取成功后得到的内容。 */
  loaded: T;
  /** 表单一开始就有的、还没保存的内容，例如重新读取之前写的。 */
  draft?: F | undefined;
  /** 把服务器上的内容变成表单里的样子。 */
  toForm: (data: T) => F;
  /**
   * 比较表单和 saved，只返回不同的字段。字段名和写法与 T 一致。填写有误时返回 problem。
   */
  toChanges: (form: F, saved: T) => { changes: object } | { problem: string };
  send: (body: { version: number; saveId: string }) => Promise<T>;
  /**
   * 有的内容取不回原来的，例如密钥：没收到回答之后又不想改了，就没有“改回去”可以提交。这时先原样
   * 提交一次别的字段，弄清之前那次有没有生效，再保存其余的修改。
   */
  settle?: {
    /** 要不要先弄清。attempts 是还不知道结果的各次保存提交的字段。 */
    isNeeded: (form: F, attempts: object[]) => boolean;
    /** 不改变内容、只让版本前进的字段。 */
    unchanged: (saved: T) => object;
    /** 弄清之后告诉人的话。latest 是现在服务器上的内容。 */
    describe: (latest: T, outcome: Outcome) => string;
  };
}

/**
 * 编辑一份带版本号的内容，不会无提示地丢失自己的输入，也不会无提示地覆盖别人的修改。
 *
 * 每次保存带一个新的编号，服务器把它和内容一起保存、一起返回。遇到冲突时只看这个编号：
 * - 最新版本是自己某次保存产生的：那次保存只能在当时看到的版本上生效，所以最新内容正好是
 *   当时的内容加上自己的修改，没有别人的改动。以它为新基准，继续保存之后的输入。
 * - 其他任何情况，包括自己保存后别人又改过：提示冲突，由用户决定，不比较内容去猜。
 *
 * 没收到回答时，在弄清结果之前一直允许再保存，并把那次涉及的字段一起提交。这样再保存既能
 * 问出结果，又会让版本号前进，之前的请求就算晚到也不会再生效。
 */
export function useVersionedForm<T extends Versioned, F extends object>({
  loaded,
  draft,
  toForm,
  toChanges,
  send,
  settle,
}: VersionedFormOptions<T, F>) {
  /** 服务器上已知的内容，保存时用它的版本号。 */
  const [saved, setSaved] = useState(loaded);
  const [form, setForm] = useState(() => draft ?? toForm(loaded));
  /** 还不知道结果的保存，都是在 saved 这个版本上提交的。 */
  const [unconfirmed, setUnconfirmed] = useState<Attempt<F>[]>([]);
  /** 别人先改过时，服务器上的最新内容。处理之前不能保存。 */
  const [conflict, setConflict] = useState<T | null>(null);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  function edit(next: F) {
    setForm(next);
    // 保存期间的输入不影响这次保存的结果提示；结果不确定的提示要留到弄清为止。
    if (!saving && unconfirmed.length === 0) setMessage(null);
  }

  /** 要提交的字段：和 saved 不同的，加上结果不明的保存涉及的，后者可能已经在服务器上生效。 */
  function collectChanges(content: F, base: T, attempts: Attempt<F>[]) {
    const changes = {};
    for (const possible of [
      base,
      ...attempts.map((attempt) => ({ ...base, ...attempt.changes })),
    ]) {
      const result = toChanges(content, possible);
      if ('problem' in result) return result;
      Object.assign(changes, result.changes);
    }
    return { changes };
  }

  async function save() {
    let base = saved;
    let content = form;
    let attempts = unconfirmed;
    /** 弄清了什么，和保存的结果一起说。 */
    let settled = '';
    let applied: Outcome['applied'];
    const report = (kind: 'success' | 'error', text: string) =>
      setMessage({ kind, text: [settled, text].filter(Boolean).join('。') });

    /** latest 正好是 base 加上 attempt。以 attempt 提交时的表单为基准，留下之后的输入。 */
    const confirm = (latest: T, attempt: Attempt<F>) => {
      const rebase = (current: F) => mergeForm(current, attempt.form, toForm(latest));
      base = latest;
      content = rebase(content);
      attempts = [];
      setSaved(latest);
      setForm(rebase);
    };

    setSaving(true);
    setMessage(null);
    try {
      while (true) {
        const submitted = attempts.map((attempt) => attempt.changes);
        const settling = attempts.length > 0 && settle?.isNeeded(content, submitted) && settle;
        const result = settling
          ? { changes: settling.unchanged(base) }
          : collectChanges(content, base, attempts);
        if ('problem' in result) return report('error', result.problem);
        const attempt = {
          saveId: crypto.randomUUID(),
          form: settling ? toForm(base) : content,
          changes: result.changes,
        };
        if (Object.keys(attempt.changes).length === 0 && attempts.length === 0) {
          // 只差首尾空白之类，和服务器上的内容没有区别。
          confirm(base, attempt);
          return settled
            ? setMessage({ kind: 'success', text: settled })
            : report('success', '已保存');
        }

        try {
          const body = { version: base.version, saveId: attempt.saveId, ...attempt.changes };
          const latest = await send(body);
          confirm(latest, attempt);
          if (!settling) return report('success', '已保存');
          // 这一次生效了，所以之前的都没有，晚到也不会再生效。
          applied = null;
          settled = settling.describe(latest, { applied, byOthers: false });
        } catch (error) {
          if (!(error instanceof ApiFailure)) throw error;
          if (error.code !== 'version_conflict') {
            if (error.uncertain) attempts = [...attempts, attempt];
            return report('error', describeFailure(error));
          }
          const latest = error.latest as T;
          // 版本也必须正好前进 1。万一有地方改了内容却没有更新编号，宁可多提示一次冲突。
          const own =
            latest.version === base.version + 1 &&
            [...attempts, attempt].find(({ saveId }) => saveId === latest.saveId);
          if (!own) {
            // 正好前进 1 时，是别人的修改占了这一版，自己的都没有生效。
            if (settling) applied = latest.version === base.version + 1 ? null : undefined;
            if (settle && (settling || settled)) {
              const text = settle.describe(latest, { applied, byOthers: true });
              setMessage({ kind: 'error', text });
            }
            return setConflict(latest);
          }
          confirm(latest, own);
          if (settling) {
            applied = own === attempt ? null : own.changes;
            settled = settling.describe(latest, { applied, byOthers: false });
          }
        }
      }
    } finally {
      setUnconfirmed(attempts);
      setSaving(false);
    }
  }

  /** 在别处改过，这里又没有没保存的内容：直接换成最新的。有没保存的就不动，保存时会提示冲突。 */
  function adopt(latest: T) {
    if (changed || saving || conflict || latest.version <= saved.version) return;
    setSaved(latest);
    setForm(toForm(latest));
    setMessage(null);
  }

  function resolveConflict(keepInput: boolean) {
    if (!conflict) return;
    const latest = toForm(conflict);
    // 保存过又改回原样的字段，也算自己改过的。
    const bases = [toForm(saved), ...unconfirmed.map((attempt) => attempt.form)];
    const merged = keepInput ? mergeForm(form, bases, latest) : latest;
    setForm(merged);
    setSaved(conflict);
    setUnconfirmed([]);
    setConflict(null);
    setMessage(
      keepInput && sameContent(merged, latest)
        ? { kind: 'success', text: '没有需要再保存的修改' }
        : null,
    );
  }

  /** 把表单里的内容写成和 conflict 一样的格式，方便逐项比较。填写有误时为 null。 */
  function inputOverConflict(): T | null {
    if (!conflict) return null;
    const result = toChanges(form, conflict);
    return 'problem' in result ? null : { ...conflict, ...result.changes };
  }

  const uncertain = unconfirmed.length > 0;
  /** 有没有需要保存的内容。上次结果不明时也算有，即使表单已经改回原样。 */
  const changed = uncertain || !sameContent(form, toForm(saved));
  useUnsaved(changed);

  return {
    saved,
    form,
    edit,
    save,
    saving,
    changed,
    uncertain,
    conflict,
    conflictInput: inputOverConflict(),
    resolveConflict,
    adopt,
    message,
  };
}

/** 三方合并：和任何一个 base 不同的字段保留 form 的，没改过的换成 latest 的。 */
export function mergeForm<F extends object>(form: F, base: F | F[], latest: F): F {
  const bases = Array.isArray(base) ? base : [base];
  const merged = { ...latest };
  for (const field of Object.keys(latest) as (keyof F)[]) {
    if (bases.some((one) => !sameContent(form[field], one[field]))) merged[field] = form[field];
  }
  return merged;
}

/** 服务器上的内容是否已经包含提交的每个字段。 */
export function contains(data: object, submitted: object): boolean {
  return Object.entries(submitted).every(([field, value]) =>
    sameContent((data as Record<string, unknown>)[field], value),
  );
}

export function sameContent(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function describeFailure(error: ApiFailure): string {
  if (error.code === 'not_signed_in') {
    // 不跳到登录页，否则输入会丢失。
    return '登录已失效，还没有保存。请在新标签页登录后，回到这里再保存。';
  }
  if (error.uncertain) return `不确定有没有保存成功，你的输入还在，请再保存一次：${error.message}`;
  return `没有保存，你的输入还在：${error.message}`;
}
