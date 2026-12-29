import { useEffect, useState } from 'react';

/** 多久以前。超过一天的写日期。 */
export function ago(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return `${new Date(iso).toLocaleDateString('zh-CN')} `;
}

/** 现在的时间，每半分钟更新，让“几分钟前”跟着变。 */
export function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  // 刚得到的结果可能比上次更新还晚，不能算出负数。
  return Math.max(now, Date.now());
}
