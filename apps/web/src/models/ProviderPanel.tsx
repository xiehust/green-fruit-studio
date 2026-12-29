import {
  AUTH_METHOD_LABELS,
  PROTOCOL_LABELS,
  type Provider,
  type SavedKey,
  type TextModelSettings,
} from '@green-fruit/shared';
import { Ban, CircleAlert, CircleCheck, Ellipsis, Plug, RotateCcw, Trash2 } from 'lucide-react';
import { SaveSection } from '../SaveSection.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { Menu, MenuItem } from '../ui/Menu.tsx';
import { describeProvider } from './describe.ts';
import { KeyFields, ProviderFields } from './ProviderFields.tsx';
import { ProviderMark } from './ProviderMark.tsx';
import { TestResult } from './TestResult.tsx';
import { type ProviderEditor, toForm } from './useProviderEditor.ts';

const describe = (provider: Omit<Provider, 'key'> & { key: SavedKey | null | true }) => [
  { label: '名称', value: provider.name },
  { label: '接口类型', value: PROTOCOL_LABELS[provider.protocol] },
  { label: '接口地址', value: provider.baseUrl ?? '' },
  { label: '区域', value: provider.region ?? '' },
  { label: '鉴权方式', value: AUTH_METHOD_LABELS[provider.auth] },
  { label: '密钥', value: describeKey(provider.key) },
];
const describeKey = (key: SavedKey | null | true) => {
  if (key === true) return '你新填的';
  if (!key) return '没有';
  return key.last4 ? `尾号 ${key.last4}` : '已保存';
};

/** 冲突时列出的内容。还不知道结果的那次保存带着新密钥时，key 是 true。 */
export const describeSaved = (data: object) => describe(data as Parameters<typeof describe>[0]);

/** 选中的供应商：连接方式、密钥、测试连接、停用和删除。 */
export function ProviderPanel({
  provider,
  editor,
  keyProblem,
  testModel,
  shownModel,
  testing,
  cannotTest,
  busy,
  now,
  onSaved,
  onTest,
  onSetDisabled,
  onRemove,
}: {
  provider: Provider;
  editor: ProviderEditor;
  keyProblem: string | null;
  /** “测试连接”用哪个模型，还没有启用的模型时为 null。 */
  testModel: TextModelSettings | null;
  /** 显示哪个模型的测试结果。 */
  shownModel: TextModelSettings | null;
  testing: boolean;
  /** 现在不能测试的原因，能测试时为 null。 */
  cannotTest: string | null;
  busy: boolean;
  now: number;
  onSaved: () => void;
  onTest: (model: TextModelSettings) => void;
  onSetDisabled: (disabled: boolean) => void;
  onRemove: () => void;
}) {
  const { tone, full } = describeProvider(provider, now);
  const disabled = provider.disabledAt !== null;

  return (
    <section className="panel provider" aria-label="连接方式">
      <header className="provider-header">
        <ProviderMark kind={provider.protocol} name={provider.name} size="large" />
        <div className="provider-title">
          <h1>
            {provider.name}
            <Badge
              tone={tone}
              icon={tone === 'ok' ? CircleCheck : tone === 'bad' ? CircleAlert : undefined}
            >
              {full}
            </Badge>
          </h1>
          <p className="muted">
            {PROTOCOL_LABELS[provider.protocol]} · {provider.baseUrl ?? provider.region}
          </p>
        </div>
        <Button
          icon={Plug}
          disabled={testing || busy || cannotTest !== null}
          aria-describedby="test-note"
          onClick={() => testModel && onTest(testModel)}
        >
          {testing ? '正在测试…' : '测试连接'}
        </Button>
        <Menu
          align="end"
          trigger={<IconButton icon={Ellipsis} label="更多操作" disabled={busy || testing} />}
        >
          <MenuItem icon={disabled ? RotateCcw : Ban} onSelect={() => onSetDisabled(!disabled)}>
            {disabled ? '恢复使用' : '停用供应商'}
          </MenuItem>
          <MenuItem icon={Trash2} danger onSelect={onRemove}>
            删除供应商
          </MenuItem>
        </Menu>
      </header>
      <p className="hint test-note" id="test-note">
        {cannotTest ??
          `测试会用“${testModel?.name}”发一到三次很短的请求，按供应商的价格收一点点钱，通常不到一分。`}
      </p>
      <TestResult model={shownModel} testing={testing} now={now} />
      <form
        className="group"
        onSubmit={async (event) => {
          event.preventDefault();
          await editor.save();
          onSaved();
        }}
      >
        <ProviderFields form={editor.form} original={toForm(editor.saved)} onChange={editor.edit} />
        <KeyFields
          auth={editor.form.auth}
          protocol={editor.form.protocol}
          saved={editor.saved.key}
          moved={editor.moved}
          works={tone === 'ok' && !editor.moved}
          keyProblem={keyProblem}
          value={editor.key}
          onChange={editor.changeKey}
          replacing={editor.replacing}
          dropped={editor.dropped}
          onReplace={editor.replace}
          onKeep={editor.keepSavedKey}
        />
        <SaveSection editor={editor} describe={describeSaved} />
      </form>
    </section>
  );
}
