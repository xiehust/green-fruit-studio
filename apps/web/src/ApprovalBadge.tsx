import {
  type ApprovalStatus,
  IMAGE_PURPOSE_LABELS,
  type ReferenceSummary,
} from '@green-fruit/shared';

const LABELS: Record<ApprovalStatus, string> = {
  none: '还没定稿',
  approved: '已定稿',
  changed: '有改动，还没有重新定稿',
};

export function ApprovalBadge({ status, disabled }: { status: ApprovalStatus; disabled: boolean }) {
  return (
    <>
      <span className={`badge ${status}`}>{LABELS[status]}</span>
      {disabled && <span className="badge">已停用</span>}
    </>
  );
}

/** 列表里的一个造型或地点：定稿状态，以及还缺哪些图。 */
export function ReferenceState({ item }: { item: ReferenceSummary }) {
  return (
    <>
      <ApprovalBadge status={item.status} disabled={item.disabledAt !== null} />
      {item.missing.length > 0 && (
        <span className="muted">
          缺{item.missing.map((purpose) => IMAGE_PURPOSE_LABELS[purpose]).join('、')}图
        </span>
      )}
    </>
  );
}
