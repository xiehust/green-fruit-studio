import { BUDGET_LIMIT_MAX_CENTS } from '@green-fruit/shared';

/** 把输入的元换算成分。留空表示暂不设置。直接处理数字文本，避免小数误差。 */
export function parseBudget(yuan: string): { cents: number | null } | { problem: string } {
  const text = yuan.trim();
  if (text === '') return { cents: null };
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return { problem: '预算上限请填写金额，最多两位小数，例如 375 或 375.50' };
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (cents > BUDGET_LIMIT_MAX_CENTS) return { problem: '预算上限过大' };
  return { cents };
}

/** 填进输入框的写法。 */
export function budgetToInput(cents: number | null): string {
  if (cents === null) return '';
  const yuan = Math.trunc(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? String(yuan) : `${yuan}.${String(rest).padStart(2, '0')}`;
}

export function formatBudget(cents: number | null): string {
  return cents === null ? '未设置' : `${budgetToInput(cents)} 元`;
}
