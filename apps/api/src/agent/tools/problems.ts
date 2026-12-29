import type { ZodError } from 'zod';

const PROBLEMS_MAX = 20;

/** 哪个字段为什么不对，写明位置，模型才知道改哪里。 */
export function describeProblems(error: ZodError, at = ''): string {
  const problems = error.issues.slice(0, PROBLEMS_MAX).map(({ path, message }) => {
    const place = path.reduce<string>(
      (text, key) =>
        typeof key === 'number' ? `${text}[${key}]` : `${text}${text && '.'}${String(key)}`,
      at,
    );
    return place ? `${place}：${message}` : message;
  });
  const more = error.issues.length - problems.length;
  return `${problems.join('；')}${more > 0 ? `；还有 ${more} 处` : ''}`;
}
