import type { Protocol } from '@green-fruit/shared';
import { Plus } from 'lucide-react';
import { classes } from '../ui/classes.ts';

/** 供应商的标志：名称的第一个字，颜色按接口类型。 */
export function ProviderMark({
  kind,
  name = '',
  size,
}: {
  kind: Protocol | 'simulated' | 'add';
  name?: string;
  size?: 'small' | 'large';
}) {
  return (
    <span className={classes('provider-mark', kind, size)} aria-hidden="true">
      {kind === 'add' ? <Plus size={16} /> : [...name.trim()][0]?.toUpperCase()}
    </span>
  );
}
