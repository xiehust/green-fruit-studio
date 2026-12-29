import {
  type CharacterRef,
  type KnownSettings,
  SETTING_NAME_MAX_LENGTH,
} from '@green-fruit/shared';
import { TextField } from '../ui/Field.tsx';
import { Select } from '../ui/Select.tsx';

const NEW = 'new';

/** 选一个已有的角色，或者写一个新角色的称呼。 */
export function CharacterSelect({
  label,
  value,
  known,
  onChange,
}: {
  label: string;
  value: CharacterRef;
  known: KnownSettings;
  onChange: (value: CharacterRef) => void;
}) {
  const people = known.characters.filter(
    (one) => !one.disabled || ('id' in value && value.id === one.id),
  );
  return (
    <div className="rescript-person">
      <Select
        label={label}
        value={'id' in value ? value.id : NEW}
        options={[
          ...people.map(({ id, name }) => ({ value: id, label: name })),
          { value: NEW, label: '新角色' },
        ]}
        onChange={(id) => onChange(id === NEW ? { name: '' } : { id })}
      />
      {'name' in value && (
        <TextField
          label="新角色的称呼"
          value={value.name}
          onChange={(name) => onChange({ name })}
          maxLength={SETTING_NAME_MAX_LENGTH}
        />
      )}
    </div>
  );
}
