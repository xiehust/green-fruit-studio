import { useRef, useState } from 'react';
import { ApiFailure } from './api.ts';

interface Attempt {
  version: number;
  changes: object;
}

export interface VersionedFormOptions<T extends { version: number }, F extends object> {
  /** 读取成功后得到的内容。 */
  loaded: T;
  /** 把服务器上的内容变成表单里的样子。 */
  toForm: (data: T) => F;
  /** 找出要提交的字段，写法和接口一致。填写有误时返回 problem。 */
  toChanges: (form: F, saved: T) => { changes: object } | { problem: string };
  send: (body: { version: number }) => Promise<T>;
}

/**
 * 编辑一份带版本号的内容，保证用户的输入不会无提示地丢失：
 * - 保存期间可以继续输入，保存成功后新输入仍在，并显示为未保存。
 * - 别人先改过时停下来，由用户决定怎么合并。
 * - 上次保存其实已经成功、只是没收到回答时，再次保存不会误报成别人改的。
 */
export function useVersionedForm<T extends { version: number }, F extends object>({
  loaded,
  toForm,
  toChanges,
  send,
}: VersionedFormOptions<T, F>) {
  /** 服务器上已知的内容，保存时用它的版本号。 */
  const [saved, setSaved] = useState(loaded);
  const [form, setForm] = useState(() => toForm(loaded));
  /** 别人先改过时，服务器上的最新内容。处理之前不能保存。 */
  const [conflict, setConflict] = useState<T | null>(null);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  /** 发出去但没收到回答的修改，可能已经生效。 */
  const unconfirmed = useRef<Attempt[]>([]);

  function edit(next: F) {
    setForm(next);
    // 保存期间的输入不影响这次保存的结果提示。
    if (!saving) setMessage(null);
  }

  async function save() {
    const submitted = form;
    let base = saved;

    /** latest 已经包含这次提交的内容。以提交时的表单为基准，留下之后的新输入。 */
    const finish = (latest: T) => {
      unconfirmed.current = [];
      setSaved(latest);
      setForm((current) => mergeForm(current, submitted, toForm(latest)));
      setMessage({ kind: 'success', text: '已保存' });
    };

    setSaving(true);
    setMessage(null);
    try {
      while (true) {
        const result = toChanges(submitted, base);
        if ('problem' in result) return setMessage({ kind: 'error', text: result.problem });
        const { changes } = result;
        if (Object.keys(changes).length === 0) return finish(base);

        const attempt = { version: base.version, changes };
        try {
          return finish(await send({ version: base.version, ...changes }));
        } catch (error) {
          if (!(error instanceof ApiFailure)) throw error;
          if (error.code !== 'version_conflict') {
            if (error.uncertain) unconfirmed.current.push(attempt);
            return setMessage({ kind: 'error', text: describeFailure(error) });
          }

          const latest = error.latest as T;
          if (contains(latest, changes)) return finish(latest);
          // 之前那次其实已经保存，而且之后没有别人改过：接着保存后来的修改。
          const wasSaved = unconfirmed.current.some(
            ({ version, changes: earlier }) =>
              latest.version === version + 1 && contains(latest, earlier),
          );
          unconfirmed.current = [];
          if (!wasSaved) return setConflict(latest);
          base = latest;
        }
      }
    } finally {
      setSaving(false);
    }
  }

  function resolveConflict(keepInput: boolean) {
    if (!conflict) return;
    setForm(keepInput ? mergeForm(form, toForm(saved), toForm(conflict)) : toForm(conflict));
    setSaved(conflict);
    setConflict(null);
    setMessage(null);
  }

  return {
    saved,
    form,
    edit,
    save,
    saving,
    changed: !sameContent(form, toForm(saved)),
    conflict,
    resolveConflict,
    message,
  };
}

/** 三方合并：从 base 之后改过的字段保留 form 的，没改过的换成 latest 的。 */
export function mergeForm<F extends object>(form: F, base: F, latest: F): F {
  const merged = { ...latest };
  for (const field of Object.keys(latest) as (keyof F)[]) {
    if (!sameContent(form[field], base[field])) merged[field] = form[field];
  }
  return merged;
}

/** 服务器上的内容是否已经包含提交的每个字段。 */
export function contains(data: object, submitted: object): boolean {
  return Object.entries(submitted).every(([field, value]) =>
    sameContent((data as Record<string, unknown>)[field], value),
  );
}

function sameContent(a: unknown, b: unknown): boolean {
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
