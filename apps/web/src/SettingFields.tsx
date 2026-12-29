import {
  DESCRIPTION_MAX_LENGTH,
  isSingleCharacter,
  SETTING_NAME_MAX_LENGTH,
} from '@green-fruit/shared';
import { TextArea, TextField } from './ui/Field.tsx';
import { Notice } from './ui/Notice.tsx';

export type SettingKind = 'character' | 'look' | 'location';

export interface SettingForm {
  name: string;
  /** 角色的关键外貌，或造型、地点的描述。 */
  description: string;
}

const TEXT = {
  character: {
    name: '固定称呼',
    description: '关键外貌描述（对所有造型都适用）',
    placeholder: '例如：十七岁，黑色长发及腰，左眼下有一颗痣',
  },
  look: {
    name: '造型名称',
    description: '外观描述',
    placeholder: '例如：白衬衫校服，袖口挽起，背旧帆布包',
  },
  location: {
    name: '地点名称',
    description: '描述',
    placeholder: '例如：废弃的旧站台，雨后积水，长椅生锈',
  },
} as const;

/** 角色、造型和地点的名称和描述，新建和修改共用。 */
export function SettingFields({
  kind,
  form,
  onChange,
}: {
  kind: SettingKind;
  form: SettingForm;
  onChange: (form: SettingForm) => void;
}) {
  const text = TEXT[kind];
  return (
    <>
      <TextField
        label={text.name}
        value={form.name}
        onChange={(name) => onChange({ ...form, name })}
        maxLength={SETTING_NAME_MAX_LENGTH}
        required
      />
      {kind === 'character' && <ShortNameHint names={[form.name]} />}
      <TextArea
        label={text.description}
        value={form.description}
        onChange={(description) => onChange({ ...form, description })}
        maxLength={DESCRIPTION_MAX_LENGTH}
        rows={4}
        placeholder={text.placeholder}
      />
    </>
  );
}

/** 只有一个字的称呼和别名可以用，但要提醒容易认错。 */
export function ShortNameHint({ names }: { names: string[] }) {
  const short = names.filter(isSingleCharacter);
  if (short.length === 0) return null;
  return (
    <Notice tone="warning">
      <p>
        {short.map((name) => `“${name.trim()}”`).join('、')}
        只有一个字，写镜头时容易和普通词语混淆，例如“明”会和“说明”“天明”混在一起。建议用更长的称呼，也可以照样保存。
      </p>
    </Notice>
  );
}
