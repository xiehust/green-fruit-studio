import {
  AUTH_METHOD_LABELS,
  hasFixedUrl,
  isVideoProtocol,
  MINIMAX_SITE_LABELS,
  type MinimaxSite,
  PROTOCOL_LABELS,
  type Provider,
  type SavedKey,
} from '@green-fruit/shared';
import { useEffect } from 'react';
import { SaveSection } from '../SaveSection.tsx';
import { describeProvider } from './describe.ts';
import { MusicLicense } from './MusicLicense.tsx';
import { KeyFields, ProviderFields } from './ProviderFields.tsx';
import { toForm, useProviderEditor } from './useProviderEditor.ts';

const describe = (provider: Omit<Provider, 'key'> & { key: SavedKey | null | true }) => [
  { label: '名称', value: provider.name },
  { label: '接口类型', value: PROTOCOL_LABELS[provider.protocol] },
  { label: '接口地址', value: provider.baseUrl ?? '' },
  provider.protocol === 'minimax'
    ? { label: '站点', value: MINIMAX_SITE_LABELS[provider.region as MinimaxSite] }
    : { label: '区域', value: provider.region ?? '' },
  { label: '鉴权方式', value: AUTH_METHOD_LABELS[provider.auth] },
  { label: '密钥', value: describeKey(provider.key) },
];
export const describeKey = (key: SavedKey | null | true) => {
  if (key === true) return '你新填的';
  if (!key) return '没有';
  return key.last4 ? `尾号 ${key.last4}` : '已保存';
};

/** 一家供应商怎么连接：名称、地址和密钥。它能提供几类模型，这里就管几类。 */
export function Connection({
  provider,
  alsoIn,
  uses,
  keyProblem,
  now,
  onEditing,
  onSaved,
}: {
  provider: Provider;
  /** 还用在别的哪几类里，例如“图片”。 */
  alsoIn: string[];
  /** 正在用它的用途。 */
  uses: string;
  keyProblem: string | null;
  now: number;
  /** 有没有没保存的修改。 */
  onEditing: (changed: boolean) => void;
  onSaved: () => void;
}) {
  const editor = useProviderEditor(provider);
  const { changed, moved, replacing, form, saved } = editor;
  useEffect(() => {
    onEditing(changed);
    return () => onEditing(false);
  }, [changed, onEditing]);
  const isVideo = isVideoProtocol(provider.protocol);
  const isTested = describeProvider(provider, now).tone === 'ok';
  return (
    <form
      className="connection"
      aria-label="连接方式"
      onSubmit={async (event) => {
        event.preventDefault();
        await editor.save();
        onSaved();
      }}
    >
      {alsoIn.length > 0 && (
        <p className="hint">这份连接也用在{alsoIn.join('、')}里，只填一次，在哪边改都一样。</p>
      )}
      <MusicLicense protocol={provider.protocol} />
      <ProviderFields form={form} original={toForm(saved)} onChange={editor.edit} />
      <KeyFields
        auth={form.auth}
        protocol={form.protocol}
        saved={saved.key}
        moved={moved}
        works={isTested && !moved}
        keyProblem={keyProblem}
        value={editor.key}
        onChange={editor.changeKey}
        replacing={replacing}
        dropped={editor.dropped}
        onReplace={editor.replace}
        onKeep={editor.keepSavedKey}
      />
      {replacing && hasFixedUrl(provider.protocol) && (
        <p className="hint">
          还有任务在等结果时，请只换同一个账户的密钥。换成别的账户，正在等的任务会查不到，要换回来才能接着查。
        </p>
      )}
      {(uses || isVideo) && (replacing || moved) && (
        <p className="hint warning-text" role="status">
          保存之后马上换成新的连接
          {[uses && `，会影响：${uses}`, isVideo && '。单独选了它的镜头也会用新的']}。
        </p>
      )}
      <SaveSection
        editor={editor}
        describe={(data) => describe(data as Parameters<typeof describe>[0])}
      />
    </form>
  );
}
