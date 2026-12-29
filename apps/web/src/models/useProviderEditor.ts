import { needsKey, type Provider } from '@green-fruit/shared';
import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { connectionOf, type ProviderForm } from './ProviderFields.tsx';

const toForm = (provider: Provider): ProviderForm => ({
  name: provider.name,
  protocol: provider.protocol,
  auth: provider.auth,
  baseUrl: provider.baseUrl ?? '',
  region: provider.region ?? '',
  newKey: false,
});

/** 改了会影响密钥发到哪里的设置没有。 */
const isMoved = (form: ProviderForm, saved: Provider) =>
  Object.entries(connectionOf(form)).some(
    ([field, value]) => value !== saved[field as keyof Provider],
  );

/** 只提交改过的字段。密钥只写“填了”，发出去之前才换成真的，见 ProviderForm.newKey。 */
function toChanges(form: ProviderForm, saved: Provider) {
  const withKey = needsKey(form.auth);
  if (withKey && !form.newKey && (!saved.key?.usable || isMoved(form, saved))) {
    return { problem: '请填写密钥' };
  }
  const next = { name: form.name.trim(), ...connectionOf(form) };
  const changed = Object.entries(next).filter(
    ([field, value]) => value !== saved[field as keyof Provider],
  );
  return {
    changes: { ...Object.fromEntries(changed), ...(withKey && form.newKey ? { key: true } : {}) },
  };
}

/** 修改供应商。密钥单独放着，保存成功或放弃之后立刻清空。 */
export function useProviderEditor(loaded: Provider) {
  const [key, setKey] = useState('');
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
  });
  const { newKey } = editor.form;
  useEffect(() => {
    if (!newKey) setKey('');
  }, [newKey]);

  return {
    ...editor,
    key,
    changeKey(next: string) {
      setKey(next);
      editor.edit({ ...editor.form, newKey: next.trim() !== '' });
    },
    moved: isMoved(editor.form, editor.saved),
  };
}
