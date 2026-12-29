import { needsKey, type Provider } from '@green-fruit/shared';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { type Outcome, useVersionedForm } from '../useVersionedForm.ts';
import { connectionOf, type ProviderForm } from './ProviderFields.tsx';

export const toForm = (provider: Provider): ProviderForm => ({
  name: provider.name,
  protocol: provider.protocol,
  auth: provider.auth,
  baseUrl: provider.baseUrl ?? '',
  region: provider.region ?? '',
  newKey: 0,
});

/** 会影响密钥发到哪里的设置改了没有。只是写法不同的地址不算。 */
const isMoved = (form: ProviderForm, saved: Provider) =>
  Object.entries(connectionOf(form)).some(
    ([field, value]) => value !== saved[field as keyof Provider],
  );

/** 只提交改过的字段。密钥只写“填了”，发出去之前才换成真的，见 ProviderForm.newKey。 */
function toChanges(form: ProviderForm, saved: Omit<Provider, 'key'> & { key: unknown }) {
  const withKey = needsKey(form.auth);
  // 还不知道结果的那次保存带着新密钥时，这里的 key 是 true。
  const hasKey = saved.key === true || (saved as Provider).key?.usable === true;
  if (withKey && !form.newKey && (!hasKey || isMoved(form, saved as Provider))) {
    return { problem: '请填写密钥' };
  }
  const next = { name: form.name.trim(), ...connectionOf(form) };
  const changed = Object.entries(next).filter(
    ([field, value]) => value !== saved[field as keyof typeof saved],
  );
  return {
    changes: { ...Object.fromEntries(changed), ...(withKey && form.newKey ? { key: true } : {}) },
  };
}

/** 上次没收到回答的保存里带着新密钥，之后又不换了：弄清到底换成了没有，照实说。 */
function describeSettledKey({ key }: Provider, { applied, byOthers }: Outcome): string {
  const last4 = key?.last4 ? `，尾号 ${key.last4}` : '';
  const isReplaced = applied && 'key' in applied;
  if (!byOthers) {
    return isReplaced
      ? `上次新填的密钥其实已经换上了${last4}。原来的已经不在，要用它得重新填一次`
      : `上次新填的密钥没有换上，仍用原来的${last4}`;
  }
  // 别人改过之后，现在的不一定是原来那一把，也可能已经不用密钥了。
  const now = key?.last4
    ? `现在保存的密钥尾号 ${key.last4}`
    : key
      ? '现在保存着一把密钥'
      : '现在没有密钥';
  if (applied === undefined) return `上次新填的密钥有没有换上，分不清了。${now}，请核对`;
  return `上次新填的密钥${isReplaced ? '换上过，之后别人又改过' : '没有换上'}。${now}`;
}

/** 修改供应商。密钥单独放着，保存成功或放弃之后立刻清空。 */
export function useProviderEditor(loaded: Provider) {
  const [key, setKey] = useState('');
  /** 点了“更换”，正在填新的。 */
  const [replacing, setReplacing] = useState(false);
  /** 别人改了地址之类的设置，刚填的密钥因此清空了。 */
  const [dropped, setDropped] = useState(false);
  const typed = useRef(0);
  const editor = useVersionedForm<Provider, ProviderForm>({
    loaded,
    toForm,
    toChanges,
    send: (body) => {
      const { key: hasKey, ...rest } = body as typeof body & { key?: true };
      return api('PATCH', `/api/providers/${loaded.id}`, {
        body: hasKey ? { ...rest, key: key.trim() } : rest,
      });
    },
    settle: {
      isNeeded: ({ newKey }, attempts) =>
        newKey === 0 && attempts.some((changes) => 'key' in changes),
      unchanged: ({ name }) => ({ name }),
      describe: describeSettledKey,
    },
  });
  const { form, edit, saved, conflict } = editor;

  // 保存成功，或者放弃自己的修改之后，立刻清空。保存途中又改过的，表单里会留着新的记号，不清。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在有了新版本时检查
  useEffect(() => {
    if (form.newKey) return;
    setKey('');
    setReplacing(false);
    setDropped(false);
  }, [saved.version]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在合并好对方的修改之后清空一次
  useEffect(() => {
    if (!dropped) return;
    setKey('');
    edit({ ...form, newKey: 0 });
  }, [dropped]);

  return {
    ...editor,
    key,
    replacing,
    dropped,
    replace: () => setReplacing(true),
    changeKey(next: string) {
      setKey(next);
      setDropped(false);
      setReplacing(true);
      typed.current += 1;
      edit({ ...form, newKey: next.trim() === '' ? 0 : typed.current });
    },
    /** 不换密钥了，接着用已经保存的。 */
    keepSavedKey() {
      setKey('');
      setDropped(false);
      setReplacing(false);
      edit({ ...form, newKey: 0 });
    },
    resolveConflict(keepInput: boolean) {
      // 密钥是照着原来的地址填的。对方改了地址，就不能悄悄把它发到那里去。
      const isDropped =
        keepInput && conflict !== null && form.newKey > 0 && isMoved(toForm(conflict), saved);
      editor.resolveConflict(keepInput);
      setDropped(isDropped);
    },
    moved: isMoved(form, saved),
  };
}
export type ProviderEditor = ReturnType<typeof useProviderEditor>;
