import {
  type ApprovalStatus,
  IMAGE_PURPOSE_LABELS,
  type ReferenceSummary,
} from '@green-fruit/shared';
import { Ban, CircleAlert, CircleCheck, CircleDashed, type LucideIcon } from 'lucide-react';
import { Badge, type Tone } from './ui/Badge.tsx';

export const APPROVAL_LOOKS: Record<
  ApprovalStatus,
  { label: string; tone: Tone; icon: LucideIcon }
> = {
  none: { label: '还没定稿', tone: 'warn', icon: CircleDashed },
  approved: { label: '已定稿', tone: 'ok', icon: CircleCheck },
  changed: { label: '有改动，还没有重新定稿', tone: 'warn', icon: CircleAlert },
};

export function ApprovalBadge({ status, disabled }: { status: ApprovalStatus; disabled: boolean }) {
  const { label, tone, icon } = APPROVAL_LOOKS[status];
  return (
    <>
      <Badge tone={tone} icon={icon}>
        {label}
      </Badge>
      {disabled && <DisabledBadge />}
    </>
  );
}

export const DisabledBadge = () => <Badge icon={Ban}>已停用</Badge>;

/** 列表里的一个造型或地点：定稿状态，以及还缺哪些图。 */
export function ReferenceState({ item }: { item: ReferenceSummary }) {
  return (
    <div className="badges">
      <ApprovalBadge status={item.status} disabled={item.disabledAt !== null} />
      {item.missing.length > 0 && (
        <span className="muted">
          缺{item.missing.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]).join('、')}图
        </span>
      )}
    </div>
  );
}
