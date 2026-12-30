import { Combobox as Base } from '@base-ui/react/combobox';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import { classes } from './classes.ts';
import { useLocked } from './locked.ts';
import type { SelectOption } from './Select.tsx';

/** 选项很多时用的下拉：打开就能打字找，停在现在选的那个。用法和 Select 一样。 */
export function SearchSelect({
  label,
  hint,
  value,
  options,
  onChange,
  searchLabel,
}: {
  label: string;
  hint?: ReactNode;
  value: string;
  options: readonly SelectOption<string>[];
  onChange: (value: string) => void;
  /** 找什么，写在输入框里，例如“找音色”。 */
  searchLabel: string;
}) {
  const isLocked = useLocked(false);
  const groups = [...Map.groupBy(options, ({ group = '' }) => group)].map(([name, items]) => ({
    value: name,
    items,
  }));
  const selected = options.find((option) => option.value === value) ?? null;
  return (
    <div className="field">
      <Base.Root
        items={groups}
        value={selected}
        isItemEqualToValue={(one, other) => one.value === other.value}
        onValueChange={(next) => {
          if (next) onChange(next.value);
        }}
        autoHighlight
        disabled={isLocked}
      >
        <Base.Label className="field-label">{label}</Base.Label>
        <Base.Trigger className={classes('input', 'select', value === '' && 'unset')}>
          <span className="select-value">
            <Base.Value />
          </span>
          <Base.Icon className="select-icon">
            <ChevronDown size={15} aria-hidden />
          </Base.Icon>
        </Base.Trigger>
        <Base.Portal>
          <Base.Positioner className="layer" sideOffset={4}>
            <Base.Popup className="popup menu search-menu" aria-label={label}>
              <div className="search-box">
                <Search size={14} aria-hidden />
                <Base.Input placeholder={searchLabel} aria-label={searchLabel} />
              </div>
              <Base.Empty>
                <p className="muted search-empty">没有找到，换个字试试</p>
              </Base.Empty>
              <Base.List className="search-list">
                {(group: (typeof groups)[number]) => (
                  <Base.Group key={group.value} items={group.items}>
                    {group.value && (
                      <Base.GroupLabel className="menu-group">{group.value}</Base.GroupLabel>
                    )}
                    <Base.Collection>
                      {(option: SelectOption<string>) => (
                        <Base.Item key={option.value} value={option} className="menu-item">
                          {option.label}
                          <Base.ItemIndicator className="menu-check">
                            <Check size={14} aria-hidden />
                          </Base.ItemIndicator>
                        </Base.Item>
                      )}
                    </Base.Collection>
                  </Base.Group>
                )}
              </Base.List>
            </Base.Popup>
          </Base.Positioner>
        </Base.Portal>
      </Base.Root>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}
